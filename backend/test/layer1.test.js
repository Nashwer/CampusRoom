import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile, readdir, realpath } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createApp } from '../src/app.js';
import { createPool, transaction } from '../src/db.js';
import { loadConfig } from '../src/config.js';
import { slots, slotTimes, dateOffset, localDate } from '../src/time.js';

process.loadEnvFile(new URL('../.env.test', import.meta.url));
const config = loadConfig();
if (new URL(config.databaseUrl).pathname !== '/web06_test' || new URL(process.env.DATABASE_INIT_URL).pathname !== '/web06_test') {
  throw new Error('测试限于独立web06_test数据库');
}
const owner = createPool(process.env.DATABASE_INIT_URL), logs = [], cases = [], requests = [];
const roomA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', roomB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', roomC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
const date = '2030-01-07';
let businessNow = new Date(`${date}T07:00:00+08:00`), backend, server, base, accounts = [], currentCase;
const evidenceDir = fileURLToPath(new URL('../evidence/第一层/', import.meta.url));
const batch = new Date().toISOString().replace(/[:.]/g, '-');
function clientFor(url) {
  return { cookie: '', token: '', async request(method, path, body, options = {}) {
    const headers = { ...(this.cookie ? { Cookie: this.cookie } : {}), ...options.headers };
    if (!['GET', 'HEAD'].includes(method) && options.security !== false) {
      headers.Origin ??= 'http://127.0.0.1:3001';
      headers['X-CSRF-Token'] ??= this.token;
    }
    if (body !== undefined) headers['Content-Type'] ??= 'application/json';
    const started = performance.now();
    const response = await fetch(url + path, { method, headers, body: body === undefined ? undefined : options.raw ? body : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const text = await response.text();
    let data; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    const setCookie = response.headers.getSetCookie();
    if (setCookie.length) this.cookie = setCookie[0].split(';')[0];
    if (data?.csrfToken) this.token = data.csrfToken;
    requests.push({ case: currentCase, method, path, status: response.status, code: data?.code,
      durationMs: Number((performance.now() - started).toFixed(3)) });
    return { status: response.status, data, headers: response.headers };
  } };
}
async function account(index, url = base) {
  const client = clientFor(url), username = `test_${batch.replace(/[^0-9]/g, '').slice(-12)}_${index}`;
  assert.equal((await client.request('GET', '/auth/session')).status, 200);
  assert.equal((await client.request('POST', '/auth/register', { username, displayName: `同学${index}`, password: 'TestOnly-Password-2030' })).status, 201);
  const oldCookie = client.cookie, oldToken = client.token;
  const result = await client.request('POST', '/auth/login', { username, password: 'TestOnly-Password-2030' });
  assert.equal(result.status, 200);
  client.user = result.data.user; client.username = username; client.oldCookie = oldCookie; client.oldToken = oldToken;
  return client;
}
const input = (roomId = roomA, slotIndex = 2, day = date) => ({ roomId, date: day, slotIndex, purpose: '课程讨论', attendees: 3 });
async function reset() {
  businessNow = new Date(`${date}T07:00:00+08:00`);
  await owner.query('TRUNCATE notifications, waitlist_entries, reservations, closure_slots, closures RESTART IDENTITY CASCADE');
  await owner.query('UPDATE rooms SET capacity = CASE id WHEN $1 THEN 6 WHEN $2 THEN 8 ELSE 4 END', [roomA, roomB]);
  await owner.query('DELETE FROM weekly_openings');
  await owner.query('INSERT INTO weekly_openings SELECT r.id,d,s.slot_index FROM rooms r CROSS JOIN generate_series(1,7) d CROSS JOIN slot_definitions s');
}
async function startBackend(options = {}) {
  const instance = await createApp(config, { clock: () => new Date(businessNow), validateResponses: true,
    logger: record => logs.push({ case: currentCase, ...record }), rateLimitMax: 1000, ...options });
  const listener = instance.app.listen(0, '127.0.0.1'); await once(listener, 'listening');
  return { instance, listener, url: `http://127.0.0.1:${listener.address().port}/api` };
}
async function stopBackend(instance, listener) {
  listener.closeIdleConnections(); await new Promise(resolve => listener.close(resolve)); await instance.close();
}
async function withDelayedSessionRead(client, work) {
  const pool = backend.pool, query = pool.query;
  const reached = Promise.withResolvers(), gate = Promise.withResolvers();
  let armed = true;
  pool.query = async function (sql, ...args) {
    const result = await query.call(this, sql, ...args);
    // 会话已从数据库载入，在用户查询完成处暂停这一次HTTP请求。
    if (armed && sql === 'SELECT id, username, display_name, role FROM users WHERE id = $1' && args[0]?.[0] === client.user.id) {
      armed = false; reached.resolve(); await gate.promise;
    }
    return result;
  };
  const reader = clientFor(base); reader.cookie = client.cookie;
  const pending = reader.request('GET', '/auth/session');
  try {
    await Promise.race([reached.promise, pending.then(() => assert.fail('会话查询应先进入暂停点'))]);
    await work({ pending, release: gate.resolve });
  } finally {
    gate.resolve();
    try { await pending; } finally { pool.query = query; }
  }
}
async function runCase(t, name, work) {
  await t.test(name, async () => {
    currentCase = name; await reset(); const started = performance.now();
    try { await work(); cases.push({ name, passed: true, durationMs: Number((performance.now() - started).toFixed(3)) }); }
    catch (error) { cases.push({ name, passed: false, message: error.message }); throw error; }
  });
}
test('第一层真实PostgreSQL与HTTP验收', async t => {
  try {
    assert.equal((await owner.query('SELECT current_database() AS db')).rows[0].db, 'web06_test');
    await owner.query('TRUNCATE notifications, waitlist_entries, reservations, closure_slots, closures, users, user_sessions RESTART IDENTITY CASCADE');
    const running = await startBackend(); backend = running.instance; server = running.listener; base = running.url;
    for (let i = 0; i < 10; i++) accounts.push(await account(i));
    const [a, b] = accounts;
    await runCase(t, '01 配置、固定节次及上海日期跨日', async () => {
      const result = await clientFor(base).request('GET', '/config');
      assert.equal(result.status, 200); assert.deepEqual(result.data.slots, slots);
      assert.equal(localDate(new Date('2026-12-12T16:00:00Z')), '2026-12-13');
      assert.equal(dateOffset('2030-01-31', 1), '2030-02-01');
      assert.equal(result.headers.get('cache-control'), 'no-store');
    });
    await runCase(t, '02 匿名会话、Cookie与登录标识轮换', async () => {
      const anonymous = clientFor(base), result = await anonymous.request('GET', '/auth/session');
      assert.equal(result.status, 200); assert.equal(result.data.user, null); assert.equal(result.data.csrfToken.length, 64);
      const cookie = result.headers.get('set-cookie');
      for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/']) assert.ok(cookie.includes(flag));
      const expires = /Expires=([^;]+)/.exec(cookie)?.[1];
      assert.ok(expires); assert.ok(Math.abs(Date.parse(expires) - Date.parse(result.data.expiresAt)) < 1000);
      assert.ok(Date.parse(expires) > Date.now() + 28790 * 1000);
      assert.notEqual(a.cookie, a.oldCookie); assert.notEqual(a.token, a.oldToken);
      const old = clientFor(base); old.cookie = a.oldCookie;
      assert.equal((await old.request('GET', '/rooms')).status, 401);
    });
    await runCase(t, '03 密码哈希与统一登录失败响应', async () => {
      const hash = (await owner.query('SELECT password_hash FROM users WHERE id=$1', [a.user.id])).rows[0].password_hash;
      assert.match(hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
      const client = clientFor(base); await client.request('GET', '/auth/session');
      const wrong = await client.request('POST', '/auth/login', { username: a.username, password: 'wrong' });
      const unknown = await client.request('POST', '/auth/login', { username: 'unknown_account', password: 'wrong' });
      assert.equal(wrong.status, 401); assert.deepEqual(wrong.data, unknown.data);
    });
    await runCase(t, '04 注册字段校验及角色注入', async () => {
      const client = clientFor(base); await client.request('GET', '/auth/session');
      const body = { username: 'role_attempt', displayName: '测试', password: 'TestOnly-Password-2030', role: 'admin' };
      assert.equal((await client.request('POST', '/auth/register', body)).status, 400);
      assert.equal((await client.request('POST', '/auth/register', { ...body, role: undefined, username: a.username })).data.code, 'USERNAME_TAKEN');
      assert.equal(a.user.role, 'user');
    });
    await runCase(t, '05 CSRF令牌与来源逐项检查', async () => {
      const body = input();
      assert.equal((await a.request('POST', '/reservations', body, { security: false })).data.code, 'CSRF_INVALID');
      assert.equal((await a.request('POST', '/reservations', body, { headers: { Origin: 'http://evil.example' } })).data.code, 'CSRF_INVALID');
      assert.equal((await a.request('POST', '/reservations', body, { headers: { 'X-CSRF-Token': a.oldToken } })).data.code, 'CSRF_INVALID');
      assert.equal((await a.request('POST', '/reservations', body, { security: false, headers: { 'X-CSRF-Token': a.token } })).data.code, 'CSRF_INVALID');
      assert.equal((await a.request('POST', '/reservations', body, { security: false, headers: { Referer: 'http://127.0.0.1:3001/page', 'X-CSRF-Token': a.token } })).status, 201);
    });
    await runCase(t, '06 匿名访问与普通用户管理权限', async () => {
      const anonymous = clientFor(base);
      for (const path of ['/rooms', `/schedule?date=${date}`, '/me/reservations']) assert.equal((await anonymous.request('GET', path)).status, 401);
      assert.equal((await a.request('GET', '/admin/rooms')).status, 403);
    });
    await runCase(t, '07 双账号预约、修改、取消及幂等', async () => {
      const created = await a.request('POST', '/reservations', input()); assert.equal(created.status, 201);
      const id = created.data.reservation.id;
      assert.equal((await b.request('POST', '/reservations', input())).data.code, 'SLOT_TAKEN');
      const updated = await a.request('PATCH', `/reservations/${id}`, { purpose: '报告讨论', attendees: 5 });
      assert.equal(updated.status, 200); assert.equal(updated.data.attendees, 5);
      const cancelled = await a.request('DELETE', `/reservations/${id}`); assert.equal(cancelled.status, 200);
      const repeated = await a.request('DELETE', `/reservations/${id}`);
      assert.deepEqual(repeated.data, cancelled.data); assert.equal(repeated.data.promotionPerformed, false);
      assert.equal((await b.request('POST', '/reservations', input())).status, 201);
      const history = await a.request('GET', '/me/reservations?scope=history');
      assert.equal(history.data.items[0].status, 'cancelled');
    });
    await runCase(t, '08 申请归属检查与个人记录隔离', async () => {
      const created = await a.request('POST', '/reservations', input()); const id = created.data.reservation.id;
      assert.equal((await b.request('PATCH', `/reservations/${id}`, { attendees: 2 })).status, 403);
      assert.equal((await b.request('DELETE', `/reservations/${id}`)).status, 403);
      assert.equal((await b.request('GET', '/me/reservations')).data.total, 0);
      assert.equal((await owner.query('SELECT status,attendees FROM reservations WHERE id=$1', [id])).rows[0].attendees, 3);
    });
    await runCase(t, '09 日程隐私、本人标识与分页', async () => {
      const created = await a.request('POST', '/reservations', input());
      const own = await a.request('GET', `/schedule?date=${date}&page=1&pageSize=1`);
      const other = await b.request('GET', `/schedule?date=${date}&page=1&pageSize=1`);
      assert.equal(own.status, 200); assert.equal(own.data.total, 3); assert.equal(own.data.items.length, 1);
      assert.equal(own.data.items[0].cells[1].myReservationId, created.data.reservation.id);
      const cell = other.data.items[0].cells[1]; assert.equal(cell.myReservationId, null); assert.equal(cell.state, 'occupied');
      assert.equal(JSON.stringify(other.data).includes(a.user.id), false); assert.equal(JSON.stringify(other.data).includes('课程讨论'), false);
      assert.equal((await a.request('GET', '/rooms?minCapacity=7')).data.items.length, 1);
      assert.equal((await a.request('GET', '/rooms?page=99')).data.items.length, 0);
    });
    await runCase(t, '10 同账号同时段唯一与重复提交', async () => {
      assert.equal((await a.request('POST', '/reservations', input())).status, 201);
      assert.equal((await a.request('POST', '/reservations', input())).data.code, 'ALREADY_RESERVED');
      assert.equal((await a.request('POST', '/reservations', input(roomB))).data.code, 'USER_TIME_CONFLICT');
    });
    await runCase(t, '11 人数及请求结构校验', async () => {
      for (const body of [{ ...input(), attendees: 7 }, { ...input(), attendees: '3' }, { ...input(), purpose: ' ' }, { ...input(), userId: b.user.id }, { ...input(), slotIndex: 7 }]) {
        assert.equal((await a.request('POST', '/reservations', body)).status, 400);
      }
      assert.equal((await a.request('POST', '/reservations', '{', { raw: true })).status, 400);
      assert.equal((await a.request('GET', '/rooms?page=0')).status, 400);
      assert.equal((await a.request('GET', '/rooms?extra=1')).status, 400);
      assert.equal((await a.request('GET', '/rooms/not-a-uuid')).status, 400);
      assert.equal((await a.request('GET', `/rooms/${randomUUID()}`)).status, 404);
    });
    await runCase(t, '12 日期窗口与实际日历校验', async () => {
      for (const day of ['2030-02-30', '2030-01-06', '2030-01-14']) {
        assert.equal((await a.request('POST', '/reservations', input(roomA, 2, day))).status, 400);
        assert.equal((await a.request('GET', `/schedule?date=${day}`)).status, 400);
      }
      assert.equal((await a.request('POST', '/reservations', input(roomA, 2, '2030-01-13'))).status, 201);
    });
    await runCase(t, '13 每周开放与临时封闭覆盖', async () => {
      await owner.query('DELETE FROM weekly_openings WHERE room_id=$1 AND slot_index=2', [roomA]);
      assert.equal((await a.request('POST', '/reservations', input())).data.code, 'ROOM_CLOSED');
      const closure = await owner.query('INSERT INTO closures(room_id,date,reason,created_by) VALUES($1,$2,$3,$4) RETURNING id', [roomB, date, '设备维护', a.user.id]);
      await owner.query('INSERT INTO closure_slots VALUES($1,2)', [closure.rows[0].id]);
      assert.equal((await a.request('POST', '/reservations', input(roomB))).data.code, 'ROOM_CLOSED');
      const schedule = await a.request('GET', `/schedule?date=${date}`);
      assert.equal(schedule.data.items[1].cells[1].closedReason, '设备维护');
      await owner.query('UPDATE closures SET released_at=clock_timestamp()');
      assert.equal((await a.request('POST', '/reservations', input(roomB))).status, 201);
    });
    await runCase(t, '14 开始前一毫秒、开始时刻与完成投影', async () => {
      const start = slotTimes(date, 1).startsAt;
      businessNow = new Date(start.getTime() - 1);
      const created = await a.request('POST', '/reservations', input(roomA, 1)); assert.equal(created.status, 201);
      businessNow = start;
      assert.equal((await b.request('POST', '/reservations', input(roomB, 1))).data.code, 'SLOT_STARTED');
      assert.equal((await a.request('DELETE', `/reservations/${created.data.reservation.id}`)).data.code, 'SLOT_STARTED');
      assert.equal((await a.request('PATCH', `/reservations/${created.data.reservation.id}`, { attendees: 2 })).data.code, 'SLOT_STARTED');
      assert.equal((await a.request('GET', `/schedule?date=${date}`)).data.items[0].cells[0].state, 'elapsed');
      businessNow = slotTimes(date, 1).endsAt;
      assert.equal((await a.request('GET', '/me/reservations?scope=history')).data.items[0].status, 'completed');
      assert.equal((await owner.query('SELECT status FROM reservations')).rows[0].status, 'confirmed');
    });
    await runCase(t, '15 未来配额及进行中预约的计数', async () => {
      assert.equal((await a.request('POST', '/reservations', input(roomA, 1))).status, 201);
      businessNow = slotTimes(date, 1).startsAt;
      for (const slot of [2, 3, 4]) assert.equal((await a.request('POST', '/reservations', input(roomA, slot))).status, 201);
      assert.equal((await a.request('POST', '/reservations', input(roomA, 5))).data.code, 'USER_QUOTA_REACHED');
      assert.equal((await a.request('GET', '/me/reservations')).data.total, 4);
    });
    await runCase(t, '16 多账号并发争用房间，5批每批8请求', async () => {
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all(accounts.slice(0, 8).map(c => c.request('POST', '/reservations', input(roomA, round + 1))));
        assert.equal(results.filter(r => r.status === 201).length, 1);
        assert.ok(results.every(r => [201, 409, 503].includes(r.status)));
      }
      assert.equal(Number((await owner.query("SELECT count(*) FROM reservations WHERE status='confirmed'")).rows[0].count), 5);
    });
    await runCase(t, '17 同账号并发争用不同房间同节次', async () => {
      const results = await Promise.all([roomA, roomB, roomC].map(room => a.request('POST', '/reservations', input(room))));
      assert.equal(results.filter(r => r.status === 201).length, 1);
      assert.equal(Number((await owner.query("SELECT count(*) FROM reservations WHERE user_id=$1 AND status='confirmed'", [a.user.id])).rows[0].count), 1);
    });
    await runCase(t, '18 并发达到个人配额，5批每批6请求', async () => {
      for (let round = 0; round < 5; round++) {
        await owner.query('TRUNCATE notifications, waitlist_entries, reservations RESTART IDENTITY CASCADE');
        const results = await Promise.all([1, 2, 3, 4, 5, 6].map(slot => a.request('POST', '/reservations', input(roomA, slot))));
        assert.ok(results.every(r => [201, 409, 503].includes(r.status)));
        const successful = results.filter(r => r.status === 201);
        const count = Number((await owner.query("SELECT count(*) FROM reservations WHERE user_id=$1 AND status='confirmed'", [a.user.id])).rows[0].count);
        assert.equal(count, successful.length); assert.ok(count >= 1 && count <= 3);
        assert.ok(results.filter(r => r.status === 409).every(r => r.data.code === 'USER_QUOTA_REACHED'));
        assert.ok(results.filter(r => r.status === 503).every(r => r.data.code === 'TRANSACTION_RETRY_EXHAUSTED'));
        logs.push({ event: 'concurrent_quota_verified', round, count, success: successful.length,
          conflict: results.filter(r => r.status === 409).length, exhausted: results.filter(r => r.status === 503).length });
        // 顺序补交单独验证配额可达性，首批并发结果仍保留在原始记录中。
        const occupied = new Set(successful.map(r => r.data.reservation.slotIndex));
        for (const slot of [1, 2, 3, 4, 5, 6].filter(slot => !occupied.has(slot))) {
          const result = await a.request('POST', '/reservations', input(roomA, slot));
          if (occupied.size < 3) { assert.equal(result.status, 201); occupied.add(slot); }
          else { assert.equal(result.status, 409); assert.equal(result.data.code, 'USER_QUOTA_REACHED'); }
        }
        assert.equal(Number((await owner.query("SELECT count(*) FROM reservations WHERE user_id=$1 AND status='confirmed'", [a.user.id])).rows[0].count), 3);
      }
    });
    await runCase(t, '19 部分唯一索引与固定节次写权限', async () => {
      const created = await a.request('POST', '/reservations', input());
      const row = created.data.reservation;
      await assert.rejects(owner.query(`INSERT INTO reservations(user_id,room_id,date,slot_index,starts_at,ends_at,purpose,attendees)
        VALUES($1,$2,$3,$4,$5,$6,'数据库约束测试',1)`, [b.user.id, roomA, date, 2, row.startsAt, row.endsAt]), { code: '23505', constraint: 'reservations_room_slot_confirmed' });
      await assert.rejects(backend.pool.query("UPDATE slot_definitions SET start_time='08:00' WHERE slot_index=1"), { code: '42501' });
      await assert.rejects(backend.pool.query('CREATE TABLE forbidden_table(id integer)'), { code: '42501' });
    });
    await runCase(t, '20 完整事务重试与通知原子回滚', async () => {
      const metrics = {}; let runs = 0;
      await transaction(backend.pool, async client => {
        await client.query('SELECT capacity FROM rooms WHERE id=$1', [roomA]);
        await client.query("INSERT INTO notifications(user_id,type,message) VALUES($1,'WAITLIST_ENDED','事务回滚验证')", [a.user.id]);
        if (++runs < 3) await owner.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
        await client.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
      }, { metrics });
      assert.equal(metrics.attempts, 3); assert.equal(metrics.retries, 2); assert.equal(metrics.serializationAborts, 2);
      assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count), 1);
      logs.push({ event: 'controlled_retry', metrics });
    });
    await runCase(t, '21 重试耗尽边界与事务回滚', async () => {
      const metrics = {};
      await assert.rejects(transaction(backend.pool, async client => {
        await client.query('SELECT capacity FROM rooms WHERE id=$1', [roomA]);
        await client.query("INSERT INTO notifications(user_id,type,message) VALUES($1,'WAITLIST_ENDED','重试耗尽验证')", [a.user.id]);
        await owner.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
        await client.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
      }, { metrics }), { status: 503, code: 'TRANSACTION_RETRY_EXHAUSTED' });
      assert.equal(metrics.attempts, 3); assert.equal(metrics.serializationAborts, 3);
      assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count), 0);
      logs.push({ event: 'controlled_retry_exhausted', metrics });
    });
    await runCase(t, '22 查询采用只读事务', async () => {
      assert.equal((await a.request('GET', `/schedule?date=${date}`)).status, 200);
      assert.equal((await a.request('GET', '/me/reservations')).status, 200);
      // 过期状态以响应投影表达，查询前后预约持久状态保持一致。
      const created = await a.request('POST', '/reservations', input(roomA, 1));
      businessNow = slotTimes(date, 1).endsAt;
      await a.request('GET', '/me/reservations?scope=history');
      assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1', [created.data.reservation.id])).rows[0].status, 'confirmed');
    });
    await runCase(t, '23 原始用途作为JSON数据返回与SQL参数绑定', async () => {
      const purpose = "<script>alert('x')</script>'; DROP TABLE users;";
      const created = await a.request('POST', '/reservations', { ...input(), purpose });
      assert.equal(created.status, 201); assert.equal(created.data.reservation.purpose, purpose);
      assert.match(created.headers.get('content-type'), /application\/json/);
      assert.equal(created.headers.get('x-content-type-options'), 'nosniff');
      assert.ok((await owner.query('SELECT count(*) FROM users')).rows[0].count > 0);
    });
    await runCase(t, '24 退出清除Cookie及服务端会话', async () => {
      const temp = await account(100);
      const cookie = temp.cookie;
      const logout = await temp.request('POST', '/auth/logout');
      assert.equal(logout.status, 204); assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
      const old = clientFor(base); old.cookie = cookie;
      assert.equal((await old.request('GET', '/rooms')).status, 401);
    });
    await runCase(t, '25 登录与注册共享限流', async () => {
      const limited = await startBackend({ rateLimitMax: 2 });
      try {
        const client = clientFor(limited.url); await client.request('GET', '/auth/session');
        for (let i = 0; i < 2; i++) assert.equal((await client.request('POST', '/auth/login', { username: 'unknown', password: 'wrong' })).status, 401);
        const result = await client.request('POST', '/auth/register', { username: 'limited_user', displayName: '限流测试', password: 'TestOnly-Password-2030' });
        assert.equal(result.status, 429); assert.equal(result.data.code, 'RATE_LIMITED'); assert.ok(Number(result.headers.get('retry-after')) > 0);
      } finally { await stopBackend(limited.instance, limited.listener); }
    });
    await runCase(t, '26 应用重新创建后会话及预约持久保留', async () => {
      const created = await a.request('POST', '/reservations', input()); assert.equal(created.status, 201);
      const running = await startBackend();
      try {
        const previous = clientFor(running.url); previous.cookie = a.cookie;
        const session = await previous.request('GET', '/auth/session');
        assert.equal(session.data.user.id, a.user.id);
        const list = await previous.request('GET', '/me/reservations');
        assert.equal(list.data.items[0].id, created.data.reservation.id);
      } finally { await stopBackend(running.instance, running.listener); }
    });
    await runCase(t, '27 独立Node进程退出后重启查询', async () => {
      const file = fileURLToPath(new URL('../src/server.js', import.meta.url));
      const port = 31991;
      async function startProcess() {
        const child = spawn(process.execPath, [file], { windowsHide: true, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
        let output = '';
        await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => { child.kill(); reject(new Error('子进程启动超时')); }, 30000);
          child.stdout.on('data', chunk => { output += chunk; if (output.includes('"event":"listening"')) { clearTimeout(timeout); resolve(); } });
          child.once('error', error => { clearTimeout(timeout); reject(error); });
          child.once('exit', code => { clearTimeout(timeout); reject(new Error(`子进程提前退出: ${code}`)); });
        });
        return child;
      }
      let child = await startProcess();
      const client = clientFor(`http://127.0.0.1:${port}/api`); client.cookie = a.cookie; client.token = a.token;
      try {
        const tomorrow = dateOffset(localDate(new Date()), 1);
        const created = await client.request('POST', '/reservations', input(roomA, 2, tomorrow)); assert.equal(created.status, 201);
        child.kill(); await once(child, 'exit');
        child = await startProcess();
        const session = await client.request('GET', '/auth/session'); assert.equal(session.data.user.id, a.user.id);
        const list = await client.request('GET', '/me/reservations'); assert.equal(list.data.items[0].id, created.data.reservation.id);
        logs.push({ event: 'process_restart_persistence', reservationId: created.data.reservation.id, passed: true });
      } finally { child.kill(); await once(child, 'exit'); }
    });
    await runCase(t, '28 HTTP重试耗尽响应与Retry-After', async () => {
      const competing = await startBackend({ onAttempt: async ({ client }) => {
        await client.query('SELECT capacity FROM rooms WHERE id=$1', [roomA]);
        await owner.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
        await client.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1', [roomA]);
      } });
      try {
        const client = clientFor(competing.url); client.cookie = a.cookie; client.token = a.token;
        const result = await client.request('POST', '/reservations', input());
        assert.equal(result.status, 503); assert.equal(result.data.code, 'TRANSACTION_RETRY_EXHAUSTED');
        assert.equal(result.headers.get('retry-after'), '1');
        assert.equal(Number((await owner.query('SELECT count(*) FROM reservations')).rows[0].count), 0);
      } finally { await stopBackend(competing.instance, competing.listener); }
    });
    await runCase(t, '29 直接预约清理同时段候补及通知的事务一致性', async () => {
      // 候补由测试夹具写入，本用例验证第一层预约写入的关联清理。
      const waiting = await owner.query('INSERT INTO waitlist_entries(user_id,room_id,date,slot_index,purpose,attendees) VALUES($1,$2,$3,2,$4,3) RETURNING id', [a.user.id, roomB, date, '夹具候补']);
      const created = await a.request('POST', '/reservations', input());
      assert.equal(created.status, 201); assert.deepEqual(created.data.cancelledWaitlistIds, [waiting.rows[0].id]);
      assert.equal((await owner.query('SELECT status,reason FROM waitlist_entries')).rows[0].reason, 'OTHER_ROOM_RESERVED');
      const notification = (await owner.query('SELECT * FROM notifications')).rows[0];
      assert.equal(notification.user_id, a.user.id); assert.equal(notification.waitlist_id, waiting.rows[0].id);
      assert.equal(notification.reservation_id, created.data.reservation.id);
    });
    await runCase(t, '30 退出与延迟会话查询并发时旧会话持续失效', async () => {
      const temp = await account(101), old = clientFor(base); old.cookie = temp.cookie;
      const saved = (await owner.query("SELECT sid FROM user_sessions WHERE sess->>'userId'=$1", [temp.user.id])).rows;
      assert.equal(saved.length, 1);
      await withDelayedSessionRead(temp, async ({ pending, release }) => {
        assert.equal((await temp.request('POST', '/auth/logout')).status, 204);
        assert.equal((await old.request('GET', '/rooms')).status, 401);
        release();
        const delayed = await pending;
        assert.equal(delayed.status, 200);
        assert.equal(delayed.headers.get('set-cookie'), null);
        assert.equal((await old.request('GET', '/rooms')).status, 401);
        assert.equal((await owner.query('SELECT sid FROM user_sessions WHERE sid=$1', [saved[0].sid])).rowCount, 0);
        logs.push({ event: 'logout_session_read_race', logoutStatus: 204, oldCookieBeforeRead: 401,
          delayedReadStatus: delayed.status, oldCookieAfterRead: 401, oldSessionRows: 0, passed: true });
      });
    });
    await runCase(t, '31 登录轮换与延迟会话查询并发时仅新会话有效', async () => {
      const temp = await account(102), old = clientFor(base); old.cookie = temp.cookie;
      const previous = (await owner.query("SELECT sid FROM user_sessions WHERE sess->>'userId'=$1", [temp.user.id])).rows[0];
      await withDelayedSessionRead(temp, async ({ pending, release }) => {
        assert.equal((await temp.request('POST', '/auth/login', { username: temp.username, password: 'TestOnly-Password-2030' })).status, 200);
        assert.notEqual(temp.cookie, old.cookie);
        assert.equal((await old.request('GET', '/rooms')).status, 401);
        release();
        const delayed = await pending;
        assert.equal(delayed.status, 200);
        assert.equal(delayed.headers.get('set-cookie'), null);
        assert.equal((await old.request('GET', '/rooms')).status, 401);
        assert.equal((await temp.request('GET', '/rooms')).status, 200);
        const sessions = (await owner.query("SELECT sid FROM user_sessions WHERE sess->>'userId'=$1", [temp.user.id])).rows;
        assert.equal(sessions.length, 1); assert.notEqual(sessions[0].sid, previous.sid);
        logs.push({ event: 'login_rotation_session_read_race', loginStatus: 200, delayedReadStatus: delayed.status,
          oldCookieAfterRead: 401, newCookieStatus: 200, authenticatedSessions: 1, passed: true });
      });
    });
    assert.equal(logs.filter(log => log.event === 'internal_error').length, 0, '接口响应应通过契约校验');
  } finally {
    if (backend && server) await stopBackend(backend, server);
    const environment = (await owner.query('SELECT version(), current_database() AS database')).rows[0];
    await owner.end();
    await mkdir(evidenceDir, { recursive: true });
    const sourceHashes = {};
    for (const folder of ['src', '../database', 'test']) {
      for (const name of (await readdir(new URL(`../${folder}/`, import.meta.url), { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name)) {
        sourceHashes[`${folder}/${name}`] = createHash('sha256').update(await readFile(new URL(`../${folder}/${name}`, import.meta.url))).digest('hex');
      }
    }
    for (const name of ['openapi.yaml', 'docs/design.md']) sourceHashes[name] = createHash('sha256').update(await readFile(new URL(`../../${name}`, import.meta.url))).digest('hex');
    await writeFile(`${evidenceDir}${batch}.json`, JSON.stringify({ batch, environment: { node: process.version, platform: process.platform,
      dependencyPath: await realpath(new URL('../node_modules/', import.meta.url)), ...environment }, sourceHashes,
      scope: '第一层HTTP及真实PostgreSQL验证；业务时间边界采用测试注入时钟；子进程重启使用实际服务器时间',
      cases, requests, logs }, null, 2));
  }
});
