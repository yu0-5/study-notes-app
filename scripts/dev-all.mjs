// 一条命令同时启动 Vite 前端和 Express 后端，避免开两个终端。
// 用法：node scripts/dev-all.mjs [--demo]
import { spawn } from 'node:child_process';

const demo = process.argv.includes('--demo');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const children = [
  spawn(npm, ['run', 'dev', '--', '--host', '127.0.0.1'], { stdio: 'inherit', env: process.env }),
  spawn(npm, ['run', 'dev:server'], {
    stdio: 'inherit',
    env: { ...process.env, ...(demo ? { DEMO_MODE: '1' } : {}) },
  }),
];

if (demo) console.log('免密钥演示模式：打开前端地址后可直接发送学习目标，Agent 使用内置离线模型。');

function shutdown() {
  for (const child of children) child.kill();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
for (const child of children) {
  child.on('exit', code => {
    if (code && code !== 0) shutdown();
  });
}
