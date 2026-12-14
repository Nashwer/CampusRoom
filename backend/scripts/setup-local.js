import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { initializeDatabase } from './init-db.js';

const backendDir = fileURLToPath(new URL('../', import.meta.url));
const runtime = path.resolve(process.argv[2] ?? 'D:/web06-runtime');
if (/^c:/i.test(runtime)) throw new Error('运行目录请放在C盘以外');
const command = process.argv[3] ?? 'setup';
const bin = path.join(runtime, 'pgsql/bin'), data = path.join(runtime, 'data');
const configPath = path.join(runtime, 'local-config.json');
function run(name, args, allowFailure = false) {
  const result = spawnSync(path.join(bin, `${name}.exe`), args, { windowsHide: true, encoding: 'utf8',
    stdio: name === 'pg_ctl' && args.includes('start') ? 'ignore' : 'pipe' });
  if (result.error) throw result.error;
  if (result.status && !allowFailure) throw new Error(`${name}: ${result.stderr || result.stdout}`);
  return result;
}
await mkdir(runtime, { recursive: true });
if (command === 'stop') { run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']); console.log('本项目数据库已停止'); process.exit(0); }
if (command === 'status') { console.log(run('pg_ctl', ['-D', data, 'status'], true).stdout.trim()); process.exit(0); }
let secrets;
if (existsSync(configPath)) secrets = JSON.parse(await readFile(configPath, 'utf8'));
else {
  if (existsSync(path.join(data, 'PG_VERSION'))) throw new Error('已有数据目录需要其对应的local-config.json');
  secrets = Object.fromEntries(['admin', 'owner', 'app', 'testOwner', 'testApp', 'session'].map(key => [key, randomBytes(32).toString('hex')]));
  await writeFile(configPath, JSON.stringify(secrets), { flag: 'wx' });
}
if (!existsSync(path.join(data, 'PG_VERSION'))) {
  const passwordFile = path.join(runtime, 'init-password.txt');
  await writeFile(passwordFile, secrets.admin, { flag: 'wx' });
  try { run('initdb', ['-D', data, '-U', 'web06_admin', '--encoding=UTF8', '--locale=C', '--auth=scram-sha-256', `--pwfile=${passwordFile}`]); }
  finally { await unlink(passwordFile); }
}
if (run('pg_ctl', ['-D', data, 'status'], true).status !== 0) {
  run('pg_ctl', ['-D', data, '-l', path.join(runtime, 'postgresql.log'), '-o', '-h 127.0.0.1 -p 55432', '-w', 'start']);
}
if (command === 'start') { console.log('本项目数据库已在127.0.0.1:55432启动'); process.exit(0); }
const url = (user, password, db) => `postgresql://${user}:${password}@127.0.0.1:55432/${db}`;
const admin = new pg.Client({ connectionString: url('web06_admin', secrets.admin, 'postgres') });
await admin.connect();
try {
  for (const [role, key] of [['web06_owner', 'owner'], ['web06_app', 'app'], ['web06_test_owner', 'testOwner'], ['web06_test_app', 'testApp']]) {
    if (!(await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role])).rowCount) {
      // 角色名来自固定清单，密码为本机生成的十六进制字符串。
      if (!/^[a-f0-9]{64}$/.test(secrets[key])) throw new Error('本机配置中的密钥格式有误');
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${secrets[key]}' NOSUPERUSER NOCREATEDB NOCREATEROLE`);
    }
  }
  for (const [db, owner] of [['web06', 'web06_owner'], ['web06_test', 'web06_test_owner']]) {
    if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [db])).rowCount) await admin.query(`CREATE DATABASE ${db} OWNER ${owner}`);
    await admin.query(`REVOKE ALL ON DATABASE ${db} FROM PUBLIC`);
    await admin.query(`GRANT CONNECT ON DATABASE ${db} TO ${owner}, ${db === 'web06' ? 'web06_app' : 'web06_test_app'}`);
  }
} finally { await admin.end(); }
for (const test of [false, true]) {
  const database = test ? 'web06_test' : 'web06';
  const owner = test ? 'web06_test_owner' : 'web06_owner', role = test ? 'web06_test_app' : 'web06_app';
  const ownerUrl = url(owner, secrets[test ? 'testOwner' : 'owner'], database);
  await initializeDatabase(ownerUrl, role);
  const env = `PORT=${test ? 3001 : 3000}\nHOST=127.0.0.1\nDATABASE_URL=${url(role, secrets[test ? 'testApp' : 'app'], database)}\nDATABASE_INIT_URL=${ownerUrl}\nDATABASE_APP_ROLE=${role}\nSESSION_SECRET=${secrets.session}\nALLOWED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://127.0.0.1:3000,http://127.0.0.1:3001\nCOOKIE_SECURE=false\n`;
  const envPath = path.join(backendDir, test ? '.env.test' : '.env');
  if (!existsSync(envPath)) await writeFile(envPath, env, { flag: 'wx' });
}
console.log('独立开发库和测试库已初始化，配置已写入后端目录的.env和.env.test');
