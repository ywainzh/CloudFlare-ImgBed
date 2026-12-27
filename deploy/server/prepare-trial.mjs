import { readFile, writeFile, mkdir, cp } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { hashPassword } from '../../functions/utils/auth/passwordHash.js';

const root = resolve('.');
const stage = resolve(root, '.deploy/stage');
await mkdir(stage, { recursive: true });
await mkdir(resolve(root, 'output'), { recursive: true });
const oldEnv = Object.fromEntries((await readFile(resolve(root, '../telegraph-Image/.deploy/server.env'), 'utf8')).trim().split('\n').map(line => {
  const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)];
}));
for (const key of ['BASIC_USER', 'BASIC_PASS', 'TG_Bot_Token', 'TG_Chat_ID']) {
  if (!oldEnv[key] || /[\r\n]/.test(oldEnv[key])) throw new Error('Required private configuration is unavailable.');
}
for (const directory of ['functions', 'database', 'deploy/profiles', 'deploy/server']) await cp(resolve(root, directory), resolve(stage, directory), { recursive: true });
for (const file of ['package.json', 'package-lock.json', 'Dockerfile']) await cp(resolve(root, file), resolve(stage, file));
await cp(resolve(root, '../Sanyue-ImgHub/dist'), resolve(stage, 'frontend-dist'), { recursive: true });
await cp(resolve(root, 'deploy/server/compose.trial.yml'), resolve(stage, 'compose.yml'));
const runtime = {
  NODE_ENV: 'production', PORT: '8080', PUBLIC_ORIGIN: 'https://imgbed.0222999.xyz', BASIC_USER: oldEnv.BASIC_USER,
  BASIC_PASS: oldEnv.BASIC_PASS, AUTH_CODE: oldEnv.BASIC_PASS,
  TG_BOT_TOKEN: oldEnv.TG_Bot_Token, TG_CHAT_ID: oldEnv.TG_Chat_ID,
  AI_CONFIG_SECRET: randomBytes(32).toString('hex'), disable_telemetry: 'true',
  EXPIRY_CLEANUP_INTERVAL_MINUTES: '10', IMAGE_TRANSFORM_CONCURRENCY: '1',
};
await writeFile(resolve(root, '.deploy/runtime.env'), Object.entries(runtime).map(([name, value]) => `${name}=${value}`).join('\n') + '\n');
const password = await hashPassword(oldEnv.BASIC_PASS);
const settings = {
  'manage@sysConfig@security': {
    auth: { admin: { adminUsername: oldEnv.BASIC_USER, adminPassword: password }, user: { authCode: password } },
    access: { sessionSecure: true, userSessionMaxAge: 90, adminSessionMaxAge: 90, imageTransformEnabled: false },
    upload: { recordUploadIp: false, moderate: { enabled: false } },
  },
  'manage@sysConfig@others': { telemetry: { enabled: false }, publicBrowse: { enabled: false }, webDAV: { enabled: false } },
  'manage@sysConfig@upload': { cfr2: { channels: [{ name: 'R2_env', savePath: 'environment variable', enabled: false }] } },
  'manage@sysConfig@page': { config: [
    { id: 'siteTitle', value: 'Image Drop · 新图床试用' },
    { id: 'ownerName', value: 'Image Drop' },
    { id: 'logoLink', value: 'https://github.com/ywainzh/Sanyue-ImgHub' },
    { id: 'wallpaperEnabled', value: false },
    { id: 'defaultUploadChannel', value: 'telegram' },
    { id: 'defaultChannelName', value: 'Telegram_env' },
    { id: 'defaultCustomerCompress', value: false },
    { id: 'defaultLanguage', value: 'zh-CN' },
  ] },
};
await writeFile(resolve(root, '.deploy/seed.json'), JSON.stringify(settings));
console.log(JSON.stringify({ stage_ready: true, telegram_configured: true, administrator: oldEnv.BASIC_USER, auth_enabled: true, remote_telemetry: false, ip_recording: false, local_storage_enabled: false }));
