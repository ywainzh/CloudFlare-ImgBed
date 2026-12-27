import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { CloudflareR2Storage } from '../../deploy/server/cloudflareR2Storage.js';

// Minimal S3-compatible stand-in for Cloudflare R2 so the adapter is exercised
// over real HTTP without touching a real bucket.
const objects = new Map();
const uploads = new Map();
const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const key = decodeURIComponent(url.pathname.replace(/^\/bucket\//, ''));
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const send = (status, headers = {}, xml = '') => { res.writeHead(status, headers); res.end(xml); };

    if (url.searchParams.has('uploads')) {
        const uploadId = `mpu-${uploads.size + 1}`;
        uploads.set(uploadId, { key, parts: new Map() });
        return send(200, { 'content-type': 'application/xml' }, `<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (url.searchParams.has('uploadId')) {
        const upload = uploads.get(url.searchParams.get('uploadId'));
        const partNumber = Number(url.searchParams.get('partNumber'));
        if (req.method === 'PUT' && partNumber) {
            upload.parts.set(partNumber, { etag: `"etag-${partNumber}"`, body });
            return send(200, { etag: `"etag-${partNumber}"` });
        }
        if (req.method === 'POST') {
            objects.set(upload.key, { body: Buffer.concat([...upload.parts].sort((a, b) => a[0] - b[0]).map(([, p]) => p.body)), type: 'image/png' });
            return send(200, { 'content-type': 'application/xml' }, '<CompleteMultipartUploadResult><ETag>"mpu"</ETag></CompleteMultipartUploadResult>');
        }
        if (req.method === 'DELETE') { uploads.delete(upload); return send(204); }
    }
    if (req.method === 'HEAD') {
        const object = objects.get(key);
        return object ? send(200, { 'content-length': object.body.length, 'content-type': object.type }) : send(404);
    }
    if (req.method === 'GET') {
        const object = objects.get(key);
        if (!object) return send(404);
        const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
        if (range) {
            const start = Number(range[1]);
            const end = range[2] ? Number(range[2]) : object.body.length - 1;
            const slice = object.body.subarray(start, end + 1);
            res.writeHead(206, { 'content-length': slice.length, 'content-range': `bytes ${start}-${end}/${object.body.length}`, 'content-type': object.type });
            return res.end(slice);
        }
        res.writeHead(200, { 'content-length': object.body.length, 'content-type': object.type });
        return res.end(object.body);
    }
    if (req.method === 'PUT') {
        const copySource = req.headers['x-amz-copy-source'];
        if (copySource) {
            const source = decodeURIComponent(copySource.replace(/^\/bucket\//, ''));
            if (!objects.has(source)) return send(404);
            if (objects.has(key)) return send(412);
            objects.set(key, objects.get(source));
            return send(200, { 'content-type': 'application/xml' }, '<CopyObjectResult><ETag>"copy"</ETag></CopyObjectResult>');
        }
        objects.set(key, { body, type: req.headers['content-type'] || 'application/octet-stream' });
        return send(200);
    }
    if (req.method === 'DELETE') { objects.delete(key); return send(204); }
    send(400);
});

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
try {
    const storage = new CloudflareR2Storage({
        bucketName: 'bucket', endpoint: `http://127.0.0.1:${port}`, region: 'auto',
        accessKeyId: 'test', secretAccessKey: 'test',
    });
    const payload = Buffer.alloc(64 * 1024, 7);
    await storage.put('blobs/a', payload, { httpMetadata: { contentType: 'image/png' } });

    assert.equal((await storage.head('blobs/a')).size, payload.length);
    assert.equal(await storage.head('blobs/missing'), null);
    assert.equal(await storage.get('blobs/missing'), null);

    const ranged = await storage.get('blobs/a', { range: { offset: 10, length: 20 } });
    assert.equal(ranged.range.offset, 10);
    assert.equal(ranged.range.length, 20);
    assert.deepEqual(Buffer.from(await new Response(ranged.body).arrayBuffer()), payload.subarray(10, 30));

    assert.equal(await storage.copyIfAbsent('blobs/a', 'blobs/b'), true);
    assert.equal(await storage.copyIfAbsent('blobs/a', 'blobs/b'), false, 'existing destination must not be overwritten');
    assert.equal(await storage.copyIfAbsent('blobs/missing', 'blobs/c'), false);

    const mpu = await storage.createMultipartUpload('blobs/mpu', { httpMetadata: { contentType: 'image/png' } });
    const part1 = await mpu.uploadPart(1, payload.subarray(0, 1024));
    const part2 = await mpu.uploadPart(2, payload.subarray(1024));
    await mpu.complete([part2, part1]);
    assert.equal((await storage.head('blobs/mpu')).size, payload.length);
    assert.equal(objects.get('blobs/mpu').type, 'image/png');

    await storage.delete('blobs/mpu');
    assert.equal(await storage.head('blobs/mpu'), null);
    console.log('Cloudflare R2 adapter passed: put, head, range get, copy-if-absent, multipart, delete');
} finally {
    server.close();
}
