import pg from 'pg';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { BusinessError, mapDatabaseError } from './errors.js';
// date 保持业务日期字符串，避免宿主机时区参与解释。
pg.types.setTypeParser(1082, value => value);
export function createPool(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 20, connectionTimeoutMillis: 5000,
    options: '-c timezone=Asia/Shanghai -c statement_timeout=10000 -c idle_in_transaction_session_timeout=15000' });
  pool.on('error', error => console.error(JSON.stringify({ event: 'database_pool_error', message: error.message })));
  return pool;
}
export async function transaction(pool, work, { clock = () => new Date(), metrics = {}, onAttempt, coordinationKeys = [] } = {}) {
  const started = performance.now();
  Object.assign(metrics, { attempts: 0, serializationAborts: 0, deadlocks: 0, retries: 0, outcome: 'failed' });
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const client = await pool.connect();
      let retry = false, discard = false, began = false;
      metrics.attempts++;
      try {
        if (coordinationKeys.length) {
          await client.query("SET lock_timeout = '1s'");
          const keys = (await client.query(`SELECT DISTINCT hashtextextended(value, 60012026)::text AS key
            FROM unnest($1::text[]) AS value ORDER BY key`, [coordinationKeys])).rows;
          const waiting = performance.now();
          try {
            for (const { key } of keys) await client.query('SELECT pg_advisory_lock($1::bigint)', [key]);
          } finally {
            metrics.coordinationWaitMs = Number(((metrics.coordinationWaitMs ?? 0) + performance.now() - waiting).toFixed(3));
          }
          await client.query('RESET lock_timeout');
        }
        // 取得协调锁后再建立快照，等待后的请求读取最新已提交状态。
        await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
        began = true;
        const now = clock();
        await onAttempt?.({ client, attempt, now });
        const result = await work(client, now);
        await client.query('COMMIT');
        metrics.outcome = 'success';
        return result;
      } catch (error) {
        if (began) await client.query('ROLLBACK').catch(() => { discard = true; });
        if (!began && error.code === '55P03' && coordinationKeys.length) {
          metrics.coordinationTimeout = true;
          throw new BusinessError(503, 'TRANSACTION_RETRY_EXHAUSTED', '当前候补竞争较多，请刷新状态后重试');
        }
        if (error.code === '40001' || error.code === '40P01') {
          if (error.code === '40001') metrics.serializationAborts++;
          else metrics.deadlocks++;
          if (attempt === 2) throw new BusinessError(503, 'TRANSACTION_RETRY_EXHAUSTED', '当前请求竞争较多，请刷新状态后重试');
          retry = true;
        } else {
          const mapped = mapDatabaseError(error);
          if (mapped instanceof BusinessError) metrics.outcome = 'business_conflict';
          throw mapped;
        }
      } finally {
        if (coordinationKeys.length && !discard) {
          try {
            await client.query('SELECT pg_advisory_unlock_all()');
            await client.query('RESET lock_timeout');
          } catch { discard = true; }
        }
        client.release(discard);
      }
      if (retry) { metrics.retries++; await sleep([20, 50][attempt]); }
    }
  } finally { metrics.durationMs = Number((performance.now() - started).toFixed(3)); }
}
export async function readSnapshot(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); }
}
