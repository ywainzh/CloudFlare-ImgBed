// Configure the built-in CloudFlare R2 channel (cfr2 / R2_env) to use real Cloudflare R2,
// then verify upload -> object bytes -> public read / HEAD / Range -> delete against the trial deployment.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { S3Client, GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';

const privateNote = await readFile('D:/Files《重要误删》/文档资料/个人知识库/AI智能体/自建项目/密匙管理.md', 'utf8');
const section = privateNote.slice(privateNote.indexOf('### R2 S3：ywainzh@gmail.com / image-drop'));
const accessKeyId = section.match(/\| Access Key ID(?: \/ Token ID)? \| `([^`]+)`/)[1];
const secretAccessKey = section.match(/#### Secret Access Key（私密）\s*```text\s*([^\s`]+)\s*```/)[1];
const runtime = Object.fromEntries((await readFile('.deploy/runtime.env', 'utf8')).trim().split('\n').map(line => { const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)]; }));
const origin = 'https://imgbed.0222999.xyz';
const endpoint = 'https://4a6d7bd8fe0fa6c77f1c81274b240d45.r2.cloudflarestorage.com';
const request = (path, options = {}) => fetch(origin + path, { signal: AbortSignal.timeout(120000), ...options });
const login = await request('/api/auth/adminLogin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: runtime.BASIC_USER, password: runtime.BASIC_PASS }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const manage = async (path, options = {}) => {
  const response = await request(path, { ...options, headers: { cookie, ...options.headers } });
  assert.ok(response.ok, `Management request failed: ${response.status}`); return response.json();
};

// 1. Point the built-in R2 channel at real Cloudflare R2.
const settings = await manage('/api/manage/sysConfig/upload');
const r2 = settings.cfr2.channels.find(channel => channel.name === 'R2_env');
assert.ok(r2, 'Built-in R2_env channel is missing');
Object.assign(r2, { mode: 'cloudflare', bucketName: 'image-drop', endpoint, region: 'auto', accessKeyId, secretAccessKey, publicUrl: '', enabled: true });
await manage('/api/manage/sysConfig/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) });
const saved = (await manage('/api/manage/sysConfig/upload')).cfr2.channels.find(channel => channel.name === 'R2_env');
assert.equal(saved.mode, 'cloudflare'); assert.equal(saved.bucketName, 'image-drop');
const publicConfig = await (await request('/api/userConfig')).json();
assert.equal(publicConfig.defaultUploadChannel, 'telegram', 'Telegram must stay the default channel');

const before = await manage('/api/manage/list?recursive=true');
const client = new S3Client({ region: 'auto', endpoint, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 2 });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
let fileId;
const report = { channel: 'R2_env (cfr2)', storage: 'cloudflare', bucket: 'image-drop', default_channel: 'telegram' };
try {
  const bytes = await readFile('../telegraph-Image/.deploy/speed-photo.png');
  // 2. Upload through the built-in channel; the server resolves img_r2 from the saved config.
  const form = new FormData(); form.set('file', new File([bytes], 'cfr2-integration-check.png', { type: 'image/png' }));
  const response = await request(`/upload?uploadChannel=cfr2&channelName=R2_env&returnFormat=full&responseFormat=object&uploadFolder=verification&autoRetry=false`, { method: 'POST', headers: { cookie }, body: form });
  const responseText = await response.text();
  assert.equal(response.status, 200, `cfr2 upload failed: ${response.status} ${responseText.slice(0, 300)}`);
  const result = JSON.parse(responseText);
  assert.ok(result.src?.startsWith(origin + '/file/'));
  fileId = decodeURIComponent(new URL(result.src).pathname.slice('/file/'.length));
  const record = (await manage('/api/manage/list?recursive=true')).files.find(item => item.name === fileId);
  assert.equal(record?.metadata.Channel, 'CloudflareR2');
  report.upload_bytes = bytes.length; report.upload = true;
  // 3. Independent S3 read: bytes must match exactly.
  const stored = await client.send(new GetObjectCommand({ Bucket: 'image-drop', Key: fileId }), { abortSignal: AbortSignal.timeout(60000) });
  assert.equal(digest(Buffer.from(await stored.Body.transformToByteArray())), digest(bytes)); report.r2_object_verified = true;
  // 4. Public read, HEAD and Range through the image host.
  const downloaded = await fetch(result.src); assert.equal(downloaded.status, 200);
  assert.equal(digest(Buffer.from(await downloaded.arrayBuffer())), digest(bytes)); report.public_read_byte_integrity = true;
  const head = await fetch(result.src, { method: 'HEAD' }); assert.equal(head.status, 200); assert.equal(Number(head.headers.get('content-length')), bytes.length); report.head = true;
  const range = await fetch(result.src, { headers: { Range: 'bytes=0-1023' } });
  assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(0, 1024)); report.range = true;
  // 5. Delete, then confirm both the public link and the underlying object are gone.
  const removed = await manage('/api/manage/delete/' + fileId, { method: 'DELETE' }); assert.equal(removed.success, true);
  assert.equal((await fetch(result.src, { cache: 'no-store' })).status, 404); report.delete = true;
  const leftovers = await client.send(new ListObjectsV2Command({ Bucket: 'image-drop', Prefix: fileId }), { abortSignal: AbortSignal.timeout(30000) });
  assert.equal(leftovers.KeyCount, 0); report.r2_object_deleted = true; fileId = null;
  const after = await manage('/api/manage/list?recursive=true'); assert.equal(after.totalCount, before.totalCount);
  report.existing_files_preserved = before.totalCount;
} finally {
  if (fileId) await manage('/api/manage/delete/' + fileId, { method: 'DELETE' }).catch(() => {});
  client.destroy();
}
await writeFile('output/cfr2-integration.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
