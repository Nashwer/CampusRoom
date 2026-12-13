import { pathToFileURL } from 'node:url';
import { createPool, transaction } from '../src/db.js';
export async function setAdmin(connectionString, username) {
  if (!/^[a-z][a-z0-9_]{2,31}$/.test(username ?? '')) throw new Error('请提供已注册账号的username');
  const pool = createPool(connectionString);
  try {
    return await transaction(pool, async client => {
      const owner = (await client.query('SELECT datdba=current_user::regrole AS owner FROM pg_database WHERE datname=current_database()')).rows[0].owner;
      if (!owner) throw new Error('请使用目标数据库所有者的DATABASE_INIT_URL');
      const row = (await client.query("UPDATE users SET role='admin' WHERE username=$1 RETURNING id,username,role", [username])).rows[0];
      if (!row) throw new Error('请先通过注册接口创建该账号');
      return row;
    });
  } finally { await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_INIT_URL) throw new Error('请配置DATABASE_INIT_URL');
  console.log(JSON.stringify(await setAdmin(process.env.DATABASE_INIT_URL, process.argv[2])));
}
