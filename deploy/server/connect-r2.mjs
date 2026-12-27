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
const channelName = 'Cloudflare-R2';
const request = (path, options = {}) => fetch(origin + path, { signal: AbortSignal.timeout(120000), ...options });
const login = await request('/api/auth/adminLogin', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: runtime.BASIC_USER, password: runtime.BASIC_PASS }) });
assert.equal(login.status, 200);
const cookie = login.headers.get('set-cookie').split(';')[0];
const manage = async (path, options = {}) => {
  const response = await request(path, { ...options, headers: { cookie, ...options.headers } });
  assert.ok(response.ok, `Management request failed: ${response.status}`); return response.json();
};
const settings = await manage('/api/manage/sysConfig/upload');
const existing = settings.s3.channels.find(channel => channel.name === channelName);
if (existing) assert.equal(existing.bucketName, 'image-drop', 'Existing channel points to a different bucket.');
const channel = { ...existing, name: channelName, type: 's3', savePath: 'database', enabled: true, accessKeyId, secretAccessKey, endpoint, region: 'auto', bucketName: 'image-drop', pathStyle: false, cdnDomain: '', userAgent: '' };
settings.s3.channels = settings.s3.channels.filter(item => item.name !== channelName).concat(channel);
await manage('/api/manage/sysConfig/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) });
const page = await manage('/api/manage/sysConfig/page');
for (const [id, value] of [['defaultUploadChannel', 'telegram'], ['defaultChannelName', 'Telegram_env']]) {
  const item = page.config.find(item => item.id === id);
  assert.ok(item, 'Page setting unavailable.'); item.value = value;
}
await manage('/api/manage/sysConfig/page', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(page) });
const publicConfig = await (await request('/api/userConfig')).json();
assert.equal(publicConfig.defaultUploadChannel, 'telegram');
assert.equal(publicConfig.defaultChannelName, 'Telegram_env');
const before = await manage('/api/manage/list?recursive=true');
const client = new S3Client({ region: 'auto', endpoint, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 2 });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
let fileId;
const report = { channel: channelName, bucket: 'image-drop', default_channel: 'telegram', telegram_preserved: settings.telegram.channels.some(item => item.enabled), public_bucket_required: false };
try {
  // An existing generated fixture contains a valid approximately 10 MB PNG.
  let bytes;
  try { bytes = await readFile('../telegraph-Image/.deploy/speed-photo.png'); }
  catch { bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf1kAAAAASUVORK5CYII=', 'base64'); }
  const form = new FormData(); form.set('file', new File([bytes], 'r2-integration-check.png', { type: 'image/png' }));
  const response = await request(`/upload?uploadChannel=s3&channelName=${channelName}&returnFormat=full&responseFormat=object&uploadFolder=verification&autoRetry=false`, { method: 'POST', headers: { cookie }, body: form });
  assert.equal(response.status, 200, `R2 image upload failed: ${response.status}`);
  const result = await response.json();
  assert.ok(result.src?.startsWith(origin + '/file/'));
  fileId = decodeURIComponent(new URL(result.src).pathname.slice('/file/'.length));
  const listed = await manage('/api/manage/list?recursive=true');
  const record = listed.files.find(item => item.name === fileId);
  assert.equal(record?.metadata.Channel, 'S3');
  assert.equal(record.metadata.ChannelName, channelName);
  report.upload_bytes = bytes.length; report.upload = true; report.metadata_provider = record.metadata.Channel;
  const stored = await client.send(new GetObjectCommand({ Bucket: 'image-drop', Key: record.metadata.S3FileKey }), { abortSignal: AbortSignal.timeout(60000) });
  assert.equal(digest(Buffer.from(await stored.Body.transformToByteArray())), digest(bytes)); report.r2_object_verified = true;
  const downloaded = await fetch(result.src, { signal: AbortSignal.timeout(120000) }); assert.equal(downloaded.status, 200);
  assert.equal(digest(Buffer.from(await downloaded.arrayBuffer())), digest(bytes)); report.public_read_byte_integrity = true;
  const head = await fetch(result.src, { method: 'HEAD' }); assert.equal(head.status, 200); report.head = true;
  const range = await fetch(result.src, { headers: { Range: 'bytes=0-1023' } });
  assert.equal(range.status, 206); assert.deepEqual(Buffer.from(await range.arrayBuffer()), bytes.subarray(0, Math.min(1024, bytes.length))); report.range = true;
  const removed = await manage('/api/manage/delete/' + fileId, { method: 'DELETE' }); assert.equal(removed.success, true);
  assert.equal((await fetch(result.src, { cache: 'no-store' })).status, 404); report.delete = true;
  const leftovers = await client.send(new ListObjectsV2Command({ Bucket: 'image-drop', Prefix: record.metadata.S3FileKey }), { abortSignal: AbortSignal.timeout(30000) });
  assert.equal(leftovers.KeyCount, 0); report.r2_object_deleted = true; fileId = null;
  const after = await manage('/api/manage/list?recursive=true'); assert.equal(after.totalCount, before.totalCount);
  report.existing_files_preserved = before.totalCount;
} finally {
  if (fileId) await manage('/api/manage/delete/' + fileId, { method: 'DELETE' }).catch(() => {});
  client.destroy();
}
await writeFile('output/r2-integration.json', JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
