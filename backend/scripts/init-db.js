import { readFile } from 'node:fs/promises';
import { createPool } from '../src/db.js';
export async function initializeDatabase(connectionString, appRole) {
  if (!/^[a-z][a-z0-9_]*$/.test(appRole)) throw new Error('DATABASE_APP_ROLE 需要为小写数据库角色名称');
  const pool = createPool(connectionString), client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(60012026)');
    const existing = (await client.query("SELECT to_regclass('public.users') AS table_name")).rows[0].table_name;
    if (!existing) {
      await client.query(await readFile(new URL('../../database/schema.sql', import.meta.url), 'utf8'));
      await client.query(await readFile(new URL('../../database/seed.sql', import.meta.url), 'utf8'));
    }
    const role = `"${appRole}"`;
    await client.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
    await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
    await client.query(`GRANT INSERT, UPDATE, DELETE ON users, rooms, weekly_openings, closures, closure_slots, reservations, waitlist_entries, notifications, user_sessions TO ${role}`);
    await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
    await client.query('COMMIT');
    return { initialized: !existing };
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); await pool.end(); }
}
if (process.argv[1] && import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1]).href) {
  if (!process.env.DATABASE_INIT_URL) throw new Error('请配置 DATABASE_INIT_URL');
  console.log(await initializeDatabase(process.env.DATABASE_INIT_URL, process.env.DATABASE_APP_ROLE ?? 'web06_app'));
}
