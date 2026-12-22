import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const test = process.argv.includes('--test');
const dir = resolve('.study-data', test ? 'test' : 'local');
const data = join(dir, 'pgdata');
const password = join(dir, 'password');
const port = test ? 55439 : 55438;
const bin = process.env.PG_BIN ?? (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '');
const pg = name => join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
function call(exe, args, extra = {}) {
  const result = spawnSync(exe, args, { windowsHide: true, stdio: 'inherit', ...extra });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error('执行失败，请检查服务、路径和端口 ' + exe);
}
function local() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(password)) writeFileSync(password, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  const secret = readFileSync(password, 'utf8').trim();
  if (!existsSync(join(data, 'PG_VERSION'))) {
    call(pg('initdb'), ['-D', data, '-U', 'postgres', '--pwfile', password, '-A', 'scram-sha-256', '-E', 'UTF8', '--locale=C']);
  }
  if (spawnSync(pg('pg_ctl'), ['status', '-D', data], { windowsHide: true }).status !== 0) {
    call(pg('pg_ctl'), ['start', '-D', data, '-l', join(dir, 'postgres.log'), '-o', '-p ' + port + ' -h 127.0.0.1', '-w']);
  }
  // Provision an unprivileged app role only in this project-owned cluster.
  const roleFile = join(dir, 'app-password');
  if (!existsSync(roleFile)) writeFileSync(roleFile, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 });
  const key = readFileSync(roleFile, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('本地数据库配置无效');
  const sql = "SELECT 'CREATE ROLE study LOGIN PASSWORD ''" + key + "''' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='study') \\gexec\n"
    + "SELECT 'CREATE DATABASE studynotes OWNER study' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname='studynotes') \\gexec\n";
  call(pg('psql'), ['-X', '-w', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-h', '127.0.0.1', '-p', String(port), 'postgres'],
    { stdio: ['pipe', 'inherit', 'inherit'], input: sql, env: { ...process.env, PGPASSWORD: secret } });
  process.env.DATABASE_URL = 'postgresql://study:' + key + '@127.0.0.1:' + port + '/studynotes';
}
function stop() {
  if (existsSync(join(data, 'postmaster.pid'))) call(pg('pg_ctl'), ['stop', '-D', data, '-m', 'fast', '-w']);
}
if (process.argv.includes('--stop')) {
  stop();
} else {
  if (!test && existsSync('.env')) process.loadEnvFile();
  const managed = test || !process.env.DATABASE_URL;
  if (managed) local();
  try {
    call(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy']);
    if (test) {
      process.env.STUDY_FILE_ROOT = join(dir, 'files');
      call(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/checkCloud.ts']);
    } else if (process.argv.includes('--start')) {
      call(process.execPath, ['scripts/dev-all.mjs']);
    }
  } finally {
    if (test) stop();
  }
}
