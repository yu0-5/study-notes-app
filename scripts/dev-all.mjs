// 一条命令同时启动 Vite 前端和 Express 后端，避免开两个终端。
// 用法：node scripts/dev-all.mjs [--demo]
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.env.STUDY_WEB_PORT ?? '5173';
const apiPort = process.env.STUDY_API_PORT ?? '3001';
const demo = process.argv.includes('--demo');
const windowsVoice = process.argv.includes('--windows-voice');
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const viteEntry = resolve(root, 'node_modules/vite/bin/vite.js');
const tsxEntry = resolve(root, 'node_modules/tsx/dist/cli.mjs');
for (const entry of [viteEntry, tsxEntry]) {
  if (!existsSync(entry)) {
    console.error(`缺少依赖入口：${entry}\n请先运行 npm ci`);
    process.exit(1);
  }
}

// 直接启动本地 JavaScript 入口，避免 Windows 对 spawn('npm.cmd') 的 EINVAL 限制。
const children = [
  spawn(process.execPath, [viteEntry, '--host', '127.0.0.1', '--port', port, '--strictPort'], {
    cwd: root, stdio: 'inherit', env: process.env,
  }),
  spawn(process.execPath, [tsxEntry, 'server/index.ts'], {
    cwd: root, stdio: 'inherit', env: { ...process.env, ...(demo ? { DEMO_MODE: '1', STUDY_GUEST: '1' } : {}),
      ...(windowsVoice ? { VOICE_PROVIDER: 'windows' } : {}) },
  }),
];

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill();
  setTimeout(() => process.exit(code), 100);
}
process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
for (const [index, child] of children.entries()) {
  const name = index === 0 ? '前端 Vite' : '后端 API';
  child.on('error', error => {
    console.error(`${name}启动失败：${error.message}`);
    shutdown(1);
  });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    console.error(`${name}已退出（${signal ?? `退出码 ${code ?? '未知'}`}），请检查端口 ${port} / ${apiPort} 是否被占用。`);
    shutdown(code || 1);
  });
}

console.log(demo
  ? `免密钥演示模式：打开 http://127.0.0.1:${port}，载入演示讲义后可离线研读；其它 AI 操作仍需密钥。`
  : `启动中：http://127.0.0.1:${port}，API：http://127.0.0.1:${apiPort}`);
