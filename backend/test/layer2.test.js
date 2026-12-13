import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { readFile, readdir, realpath, mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { createPool, transaction } from '../src/db.js';
import { BusinessError } from '../src/errors.js';
import { loadConfig } from '../src/config.js';
import { slotTimes, localDate, dateOffset } from '../src/time.js';

process.loadEnvFile(new URL('../.env.test', import.meta.url));
const config = loadConfig();
if (new URL(config.databaseUrl).pathname !== '/web06_test' || new URL(process.env.DATABASE_INIT_URL).pathname !== '/web06_test') throw new Error('第二层验证限于独立测试库');
const owner = createPool(process.env.DATABASE_INIT_URL), cases = [], requests = [], logs = [];
const batch = new Date().toISOString().replace(/[:.]/g, '-');
const day = '2030-01-07', roomA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', roomB = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab', roomC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaac';
let now = new Date(`${day}T07:00:00+08:00`), backend, listener, base, currentCase;
const accounts = [];
function clientFor(url) {
  return { cookie: '', token: '', async request(method, endpoint, body, options = {}) {
    const headers = { ...(this.cookie ? { Cookie: this.cookie } : {}), ...options.headers };
    if (method !== 'GET' && options.security !== false) { headers.Origin ??= 'http://127.0.0.1:3001'; headers['X-CSRF-Token'] ??= this.token; }
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const started = performance.now();
    const response = await fetch(url + endpoint, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const text = await response.text(); const data = text ? JSON.parse(text) : null;
    if (response.headers.getSetCookie().length) this.cookie = response.headers.getSetCookie()[0].split(';')[0];
    if (data?.csrfToken) this.token = data.csrfToken;
    requests.push({ case: currentCase, method, endpoint, status: response.status, code: data?.code, durationMs: Number((performance.now() - started).toFixed(3)) });
    return { status: response.status, data, text, headers: response.headers };
  } };
}
async function account(index) {
  const client = clientFor(base), username = `l2_${Date.now()}_${index}`;
  await client.request('GET', '/auth/session');
  assert.equal((await client.request('POST', '/auth/register', { username, displayName: `二层账号${index}`, password: 'Layer2Only-Password-2030' })).status, 201);
  const logged = await client.request('POST', '/auth/login', { username, password: 'Layer2Only-Password-2030' });
  assert.equal(logged.status, 200); client.user = logged.data.user; return client;
}
const input = (roomId = roomA, slotIndex = 2, date = day) => ({ roomId, slotIndex, date, purpose: '候补流程验证', attendees: 3 });
async function reserve(client, body = input()) { const result = await client.request('POST', '/reservations', body); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data.reservation; }
async function join(client, body = input()) { const result = await client.request('POST', '/waitlists', body); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data; }
async function clearBusiness() {
  await owner.query('TRUNCATE notifications,waitlist_entries,reservations,closure_slots,closures RESTART IDENTITY CASCADE');
}
async function reset() {
  now = new Date(`${day}T07:00:00+08:00`); await clearBusiness();
  await owner.query('UPDATE rooms SET capacity=CASE id WHEN $1 THEN 6 WHEN $2 THEN 8 ELSE 4 END', [roomA, roomB]);
  await owner.query('DELETE FROM weekly_openings');
  await owner.query('INSERT INTO weekly_openings SELECT r.id,d,s.slot_index FROM rooms r CROSS JOIN generate_series(1,7) d CROSS JOIN slot_definitions s');
}
async function runCase(t, name, work) {
  await t.test(name, async () => {
    currentCase = name; await reset(); const started = performance.now();
    try { await work(); cases.push({ name, passed: true, durationMs: Number((performance.now() - started).toFixed(3)) }); }
    catch (error) { cases.push({ name, passed: false, message: error.message }); throw error; }
  });
}
async function occupySix(a, c) { for (let i=1;i<=6;i++) await reserve(i <= 3 ? a : c, input(roomA, i)); }
test('第二层真实数据库及候补递补验收', async t => {
  try {
    await owner.query('TRUNCATE notifications,waitlist_entries,reservations,closure_slots,closures,users,user_sessions RESTART IDENTITY CASCADE');
    backend = await createApp(config, { clock: () => new Date(now), validateResponses: true, rateLimitMax: 1000, logger: record => logs.push({ case: currentCase, ...record }) });
    listener = backend.app.listen(0, '127.0.0.1'); await once(listener, 'listening'); base = `http://127.0.0.1:${listener.address().port}/api`;
    for (let i=0;i<8;i++) accounts.push(await account(i));
    const [a,b,c,d] = accounts;
    await runCase(t, '01 A取消后B取得预约，状态及通知对应', async () => {
      const reservation = await reserve(a), waiting = await join(b);
      const before = await b.request('GET', '/me/state'); assert.equal(before.data.activeWaitlistCount, 1);
      const cancelled = await a.request('DELETE', `/reservations/${reservation.id}`);
      assert.equal(cancelled.status, 200); assert.equal(cancelled.data.promotionPerformed, true);
      assert.equal(JSON.stringify(cancelled.data).includes(b.user.id), false);
      const state = await b.request('GET', '/me/state');
      assert.equal(state.status, 200); assert.equal(state.data.waitlists.length, 0); assert.equal(state.data.futureReservationCount, 1);
      assert.equal(state.data.notifications[0].type, 'WAITLIST_PROMOTED');
      assert.equal(state.data.notifications[0].reservationId, state.data.reservations[0].id);
      const history = await b.request('GET', '/me/waitlists?scope=history');
      assert.equal(history.data.items[0].id, waiting.id); assert.equal(history.data.items[0].status, 'promoted');
      assert.equal(history.data.items[0].promotedReservationId, state.data.reservations[0].id);
    });
    await runCase(t, '02 按入队序号依次递补B和C', async () => {
      const reservation = await reserve(a), first = await join(b), second = await join(c);
      assert.equal(first.position, 1); assert.equal(second.position, 2);
      await a.request('DELETE', `/reservations/${reservation.id}`);
      const bState = (await b.request('GET', '/me/state')).data;
      assert.equal(bState.reservations.length, 1);
      assert.equal((await c.request('GET', '/me/waitlists')).data.items[0].position, 1);
      assert.equal((await b.request('DELETE', `/reservations/${bState.reservations[0].id}`)).data.promotionPerformed, true);
      assert.equal((await c.request('GET', '/me/state')).data.reservations.length, 1);
    });
    await runCase(t, '03 主动退出及重复退出保持原结果', async () => {
      await reserve(a); const first = await join(b); await join(c);
      const left = await b.request('DELETE', `/waitlists/${first.id}`), repeated = await b.request('DELETE', `/waitlists/${first.id}`);
      assert.equal(left.data.status, 'cancelled'); assert.deepEqual(left.data, repeated.data);
      assert.equal((await c.request('GET', '/me/waitlists')).data.items[0].position, 1);
    });
    await runCase(t, '04 空闲拒绝候补及重复入队校验', async () => {
      assert.equal((await b.request('POST', '/waitlists', input())).data.code, 'SLOT_AVAILABLE');
      await reserve(a); await join(b);
      assert.equal((await b.request('POST', '/waitlists', input())).data.code, 'ALREADY_WAITLISTED');
      assert.equal((await b.request('POST', '/waitlists', { ...input(), purpose: ' ' })).status, 400);
      assert.equal((await b.request('POST', '/waitlists', { ...input(), attendees: 7 })).status, 400);
    });
    await runCase(t, '05 加入前检查本人同时段预约', async () => {
      await reserve(a); await reserve(b, input(roomB));
      assert.equal((await b.request('POST', '/waitlists', input())).data.code, 'USER_TIME_CONFLICT');
      assert.equal((await a.request('POST', '/waitlists', input())).data.code, 'ALREADY_RESERVED');
    });
    await runCase(t, '06 有效候补配额为5', async () => {
      await occupySix(a,c);
      for (const i of [1,2,3,4,5]) await join(b, input(roomA,i));
      assert.equal((await b.request('POST', '/waitlists', input(roomA,6))).data.code, 'WAITLIST_QUOTA_REACHED');
      assert.equal((await b.request('GET', '/me/state')).data.activeWaitlistCount, 5);
    });
    await runCase(t, '07 直接预约清理本人同时段的两条候补', async () => {
      await reserve(a); await reserve(c,input(roomB));
      await join(b); await join(b,input(roomB));
      const booked = await b.request('POST', '/reservations', input(roomC));
      assert.equal(booked.status, 201); assert.equal(booked.data.cancelledWaitlistIds.length, 2);
      const state = (await b.request('GET', '/me/state')).data;
      assert.equal(state.waitlists.length,0); assert.equal(state.notifications.length,2);
      assert.ok(state.notifications.every(n=>n.type==='WAITLIST_ENDED'));
    });
    await runCase(t, '08 递补成功清理其他房间候补并通知', async () => {
      const reservation = await reserve(a); await reserve(c,input(roomB));
      const target = await join(b); const other = await join(b,input(roomB));
      assert.equal((await a.request('DELETE', `/reservations/${reservation.id}`)).data.promotionPerformed,true);
      const state = (await b.request('GET','/me/state')).data;
      assert.equal(state.reservations.length,1); assert.equal(state.waitlists.length,0); assert.equal(state.notifications.length,2);
      const rows=(await owner.query('SELECT id,status,reason FROM waitlist_entries WHERE user_id=$1',[b.user.id])).rows;
      assert.equal(rows.find(r=>r.id===target.id).status,'promoted'); assert.equal(rows.find(r=>r.id===other.id).reason,'OTHER_ROOM_RESERVED');
    });
    await runCase(t, '09 队首等待期间达到预约上限后顺延C', async () => {
      const reservation=await reserve(a); const first=await join(b); await join(c);
      for(const slot of [3,4,5]) await reserve(b,input(roomB,slot));
      const result=await a.request('DELETE',`/reservations/${reservation.id}`); assert.equal(result.data.promotionPerformed,true);
      const ended=(await b.request('GET','/me/waitlists?scope=history')).data.items.find(w=>w.id===first.id);
      assert.equal(ended.status,'ineligible'); assert.equal(ended.reason,'USER_QUOTA_REACHED');
      assert.equal((await b.request('GET','/me/state')).data.notifications[0].type,'WAITLIST_ENDED');
      assert.equal((await c.request('GET','/me/state')).data.reservations.length,1);
    });
    await runCase(t, '10 递补时复核人数，夹具调整容量后顺延', async () => {
      const reservation=await reserve(a); await join(b,{...input(),attendees:6}); await join(c);
      await owner.query('UPDATE rooms SET capacity=4 WHERE id=$1',[roomA]);
      assert.equal((await a.request('DELETE',`/reservations/${reservation.id}`)).data.promotionPerformed,true);
      assert.equal((await b.request('GET','/me/waitlists?scope=history')).data.items[0].reason,'CAPACITY_CHANGED');
      assert.equal((await c.request('GET','/me/state')).data.reservations.length,1);
    });
    await runCase(t, '11 递补时重验同时段预约，夹具构造资格变化', async () => {
      const reservation=await reserve(a); await join(b); await join(c);
      const times=slotTimes(day,2);
      await owner.query('INSERT INTO reservations(user_id,room_id,date,slot_index,starts_at,ends_at,purpose,attendees) VALUES($1,$2,$3,2,$4,$5,$6,2)',[b.user.id,roomB,day,times.startsAt,times.endsAt,'资格复核夹具']);
      assert.equal((await a.request('DELETE',`/reservations/${reservation.id}`)).data.promotionPerformed,true);
      assert.equal((await b.request('GET','/me/waitlists?scope=history')).data.items[0].reason,'USER_TIME_CONFLICT');
    });
    await runCase(t, '12 递补前复核开放状态并结束受影响候补', async () => {
      const reservation=await reserve(a); await join(b); await join(c);
      await owner.query('DELETE FROM weekly_openings WHERE room_id=$1 AND slot_index=2',[roomA]);
      const result=await a.request('DELETE',`/reservations/${reservation.id}`);
      assert.equal(result.status,200); assert.equal(result.data.promotionPerformed,false);
      for(const client of [b,c]) assert.equal((await client.request('GET','/me/waitlists?scope=history')).data.items[0].reason,'ROOM_CLOSED');
    });
    await runCase(t, '13 截止前一毫秒可入队，恰好截止停止递补', async () => {
      const reservation=await reserve(a); const cutoff=slotTimes(day,2).waitlistClosesAt;
      now=new Date(cutoff.getTime()-1); const waiting=await join(b);
      now=cutoff;
      assert.equal((await c.request('POST','/waitlists',input())).data.code,'WAITLIST_CLOSED');
      assert.equal((await a.request('DELETE',`/reservations/${reservation.id}`)).data.promotionPerformed,false);
      const state=(await b.request('GET','/me/state')).data; assert.equal(state.activeWaitlistCount,0);
      const history=(await b.request('GET','/me/waitlists?scope=history')).data.items[0];
      assert.equal(history.status,'expired'); assert.equal(history.reason,'WAITLIST_CLOSED'); assert.equal(history.position,null);
      assert.equal((await owner.query('SELECT status FROM waitlist_entries WHERE id=$1',[waiting.id])).rows[0].status,'waiting');
    });
    await runCase(t, '14 候补截止后仍可直接预约至开始前', async () => {
      const reservation=await reserve(a); await join(b);
      now=new Date(slotTimes(day,2).waitlistClosesAt.getTime()+1);
      await a.request('DELETE',`/reservations/${reservation.id}`);
      assert.equal((await b.request('POST','/reservations',input())).status,201);
      assert.equal((await b.request('GET','/me/waitlists?scope=history')).data.items[0].status,'expired');
    });
    await runCase(t, '15 过期候补退出与重复退出返回既有终态', async () => {
      await reserve(a); const waiting=await join(b); now=slotTimes(day,2).waitlistClosesAt;
      const first=await b.request('DELETE',`/waitlists/${waiting.id}`),second=await b.request('DELETE',`/waitlists/${waiting.id}`);
      assert.equal(first.data.status,'expired'); assert.deepEqual(first.data,second.data);
    });
    await runCase(t, '16 已递补候补再次退出保留已取得的预约', async () => {
      const reservation=await reserve(a),waiting=await join(b);
      await a.request('DELETE',`/reservations/${reservation.id}`);
      const left=await b.request('DELETE',`/waitlists/${waiting.id}`); assert.equal(left.data.status,'promoted');
      assert.equal((await b.request('GET','/me/state')).data.reservations.length,1);
    });
    await runCase(t, '17 通知写入故障时整个取消与递补回滚', async () => {
      const reservation=await reserve(a),waiting=await join(b);
      await owner.query(`CREATE FUNCTION fail_l2_notification() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled notification failure'; END $$`);
      await owner.query('CREATE TRIGGER fail_l2_notification BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION fail_l2_notification()');
      try {
        const result=await a.request('DELETE',`/reservations/${reservation.id}`); assert.equal(result.status,500);
        assert.equal((await owner.query('SELECT status FROM reservations WHERE id=$1',[reservation.id])).rows[0].status,'confirmed');
        assert.equal((await owner.query('SELECT status FROM waitlist_entries WHERE id=$1',[waiting.id])).rows[0].status,'waiting');
        assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count),0);
      } finally { await owner.query('DROP TRIGGER fail_l2_notification ON notifications'); await owner.query('DROP FUNCTION fail_l2_notification()'); }
      assert.equal((await a.request('DELETE',`/reservations/${reservation.id}`)).data.promotionPerformed,true);
    });
    await runCase(t, '18 八次并发取消仅递补一次并生成一条结果通知', async () => {
      const reservation=await reserve(a); await join(b);
      const results=await Promise.all(Array.from({length:8},()=>a.request('DELETE',`/reservations/${reservation.id}`)));
      assert.ok(results.every(r=>[200,503].includes(r.status)));
      assert.equal(results.filter(r=>r.data.promotionPerformed===true).length,1);
      assert.equal(Number((await owner.query("SELECT count(*) FROM reservations WHERE status='confirmed'")).rows[0].count),1);
      assert.equal(Number((await owner.query('SELECT count(*) FROM notifications')).rows[0].count),1);
    });
    await runCase(t, '19 取消与新入队交错，10批每批2请求', async () => {
      for(let round=0;round<10;round++) {
        await clearBusiness(); const reservation=await reserve(a);
        const [cancelled,joined]=await Promise.all([a.request('DELETE',`/reservations/${reservation.id}`),b.request('POST','/waitlists',input())]);
        assert.equal(cancelled.status,200); assert.ok([201,409,503].includes(joined.status));
        const counts=(await owner.query(`SELECT (SELECT count(*) FROM reservations WHERE status='confirmed') AS reservations,
          (SELECT count(*) FROM waitlist_entries WHERE status='waiting') AS waiting`)).rows[0];
        assert.equal(Number(counts.waiting),0);
        assert.equal(Number(counts.reservations),joined.status===201 ? 1 : 0);
      }
    });
    await runCase(t, '20 同账号八次并发入队保留一条有效候补', async () => {
      await reserve(a);
      const results=await Promise.all(Array.from({length:8},()=>b.request('POST','/waitlists',input())));
      assert.equal(results.filter(r=>r.status===201).length,1); assert.equal(results.filter(r=>r.status===409).length,7);
      assert.equal(Number((await owner.query("SELECT count(*) FROM waitlist_entries WHERE status='waiting'")).rows[0].count),1);
    });
    await runCase(t, '21 六次并发加入候补保持配额上限', async () => {
      await occupySix(a,c);
      const results=await Promise.all([1,2,3,4,5,6].map(slot=>b.request('POST','/waitlists',input(roomA,slot))));
      assert.equal(results.filter(r=>r.status===201).length,5);
      assert.equal(results.filter(r=>r.status===409&&r.data.code==='WAITLIST_QUOTA_REACHED').length,1);
      const count=Number((await owner.query("SELECT count(*) FROM waitlist_entries WHERE status='waiting'")).rows[0].count);
      assert.equal(count,5);
      assert.equal((await b.request('GET','/me/state')).data.activeWaitlistCount,5);
    });
    await runCase(t, '22 同时取消两间房保持用户同节次唯一，5批每批2请求', async () => {
      for(let round=0;round<5;round++) {
        await clearBusiness(); const ra=await reserve(a),rc=await reserve(c,input(roomB));
        await join(b); await join(b,input(roomB));
        const results=await Promise.all([a.request('DELETE',`/reservations/${ra.id}`),c.request('DELETE',`/reservations/${rc.id}`)]);
        assert.ok(results.every(r=>[200,409,503].includes(r.status)));
        for(const [index,client,id] of [[0,a,ra.id],[1,c,rc.id]]) if(results[index].status!==200) assert.equal((await client.request('DELETE',`/reservations/${id}`)).status,200);
        const state=(await b.request('GET','/me/state')).data; assert.equal(state.reservations.length,1); assert.equal(state.waitlists.length,0);
        assert.equal(state.notifications.filter(n=>n.type==='WAITLIST_PROMOTED').length,1);
      }
    });
    await runCase(t, '23 通知归属、已读幂等及分页', async () => {
      const reservation=await reserve(a); await join(b); await a.request('DELETE',`/reservations/${reservation.id}`);
      const notification=(await b.request('GET','/notifications?unreadOnly=true&pageSize=1')).data.items[0];
      assert.equal((await a.request('PATCH',`/notifications/${notification.id}`,{read:true})).status,403);
      const read=await b.request('PATCH',`/notifications/${notification.id}`,{read:true}); assert.equal(read.status,200); assert.ok(read.data.readAt);
      now=new Date(now.getTime()+1000);
      assert.deepEqual((await b.request('PATCH',`/notifications/${notification.id}`,{read:true})).data,read.data);
      assert.equal((await b.request('GET','/notifications?unreadOnly=true')).data.total,0);
      assert.equal((await a.request('GET','/notifications')).data.total,0);
      assert.equal((await b.request('PATCH',`/notifications/${notification.id}`,{read:false})).status,400);
      assert.equal((await b.request('PATCH',`/notifications/${randomUUID()}`,{read:true})).status,404);
    });
    await runCase(t, '24 个人快照限制最近20条通知并返回未读总数', async () => {
      await owner.query("INSERT INTO notifications(user_id,type,message) SELECT $1,'WAITLIST_ENDED','分页夹具' FROM generate_series(1,25)",[b.user.id]);
      const state=(await b.request('GET','/me/state')).data;
      assert.equal(state.notifications.length,20); assert.equal(state.unreadNotificationCount,25);
      assert.equal((await b.request('GET','/notifications?page=2&pageSize=20')).data.items.length,5);
    });
    await runCase(t, '25 条件请求支持弱标签、列表与通配符，304正文为空', async () => {
      for(const endpoint of [`/schedule?date=${day}`,'/me/state']) {
        const first=await b.request('GET',endpoint),etag=first.headers.get('etag'); assert.ok(etag);
        assert.equal(first.headers.get('cache-control'),'private, no-cache'); assert.equal(first.headers.get('vary'),'Cookie');
        for(const tag of [etag,`W/${etag}`,`"another", ${etag}`,'*']) {
          const conditional=await b.request('GET',endpoint,undefined,{headers:{'If-None-Match':tag}});
          assert.equal(conditional.status,304); assert.equal(conditional.text,''); assert.equal(conditional.headers.get('etag'),etag);
        }
      }
    });
    await runCase(t, '26 ETag绑定用户及URL，认证在条件请求前执行', async () => {
      const first=await a.request('GET','/me/state'),tag=first.headers.get('etag');
      const other=await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':tag}}); assert.equal(other.status,200); assert.notEqual(other.headers.get('etag'),tag);
      assert.equal((await clientFor(base).request('GET','/me/state',undefined,{headers:{'If-None-Match':'*'}})).status,401);
      const schedule=await a.request('GET',`/schedule?date=${day}`);
      const another=await a.request('GET',`/schedule?date=${day}&pageSize=20`,undefined,{headers:{'If-None-Match':schedule.headers.get('etag')}});
      assert.equal(another.status,200); assert.notEqual(another.headers.get('etag'),schedule.headers.get('etag'));
    });
    await runCase(t, '27 截止时间跨越触发快照ETag变化，GET保留持久状态', async () => {
      await reserve(a); const waiting=await join(b); const cutoff=slotTimes(day,2).waitlistClosesAt;
      now=new Date(cutoff.getTime()-1000);
      const state=await b.request('GET','/me/state'),schedule=await b.request('GET',`/schedule?date=${day}`);
      now=new Date(cutoff.getTime()-1);
      assert.equal((await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':state.headers.get('etag')}})).status,304);
      now=cutoff;
      const changed=await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':state.headers.get('etag')}});
      assert.equal(changed.status,200); assert.equal(changed.data.activeWaitlistCount,0);
      assert.equal((await b.request('GET',`/schedule?date=${day}`,undefined,{headers:{'If-None-Match':schedule.headers.get('etag')}})).status,200);
      assert.equal((await owner.query('SELECT status FROM waitlist_entries WHERE id=$1',[waiting.id])).rows[0].status,'waiting');
    });
    await runCase(t, '28 预约开始及结束引起个人快照变化', async () => {
      await reserve(a,input(roomA,1)); const before=await a.request('GET','/me/state');
      now=slotTimes(day,1).startsAt;
      const ongoing=await a.request('GET','/me/state',undefined,{headers:{'If-None-Match':before.headers.get('etag')}});
      assert.equal(ongoing.status,200); assert.equal(ongoing.data.futureReservationCount,0); assert.equal(ongoing.data.reservations[0].canCancel,false);
      now=slotTimes(day,1).endsAt;
      const ended=await a.request('GET','/me/state',undefined,{headers:{'If-None-Match':ongoing.headers.get('etag')}});
      assert.equal(ended.status,200); assert.equal(ended.data.reservations.length,0);
    });
    await runCase(t, '29 新通知及已读状态参与ETag计算', async () => {
      const reservation=await reserve(a); await join(b); const before=await b.request('GET','/me/state');
      await a.request('DELETE',`/reservations/${reservation.id}`);
      const promoted=await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':before.headers.get('etag')}}); assert.equal(promoted.status,200);
      const id=promoted.data.notifications[0].id; await b.request('PATCH',`/notifications/${id}`,{read:true});
      const read=await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':promoted.headers.get('etag')}});
      assert.equal(read.status,200); assert.equal(read.data.unreadNotificationCount,0);
      await b.request('PATCH',`/notifications/${id}`,{read:true});
      assert.equal((await b.request('GET','/me/state',undefined,{headers:{'If-None-Match':read.headers.get('etag')}})).status,304);
    });
    await runCase(t, '30 候补接口权限与CSRF检查', async () => {
      await reserve(a); const waiting=await join(b);
      assert.equal((await c.request('DELETE',`/waitlists/${waiting.id}`)).status,403);
      assert.equal((await b.request('POST','/waitlists',input(roomB),{security:false})).data.code,'CSRF_INVALID');
      assert.equal((await clientFor(base).request('GET','/me/waitlists')).status,401);
      assert.equal((await clientFor(base).request('GET','/notifications')).status,401);
      assert.equal((await b.request('DELETE',`/waitlists/${randomUUID()}`)).status,404);
    });
    await runCase(t, '31 独立Node进程重启后继续候补并查询递补结果', async () => {
      const serverFile=fileURLToPath(new URL('../src/server.js',import.meta.url)),port=31992;
      async function start() {
        const child=spawn(process.execPath,[serverFile],{windowsHide:true,env:{...process.env,PORT:String(port)},stdio:['ignore','pipe','pipe']});
        let output='';
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{child.kill();reject(new Error('子进程启动超时'));},30000);
          child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('"event":"listening"')){clearTimeout(timer);resolve();}});
          child.once('error',error=>{clearTimeout(timer);reject(error);});child.once('exit',code=>{clearTimeout(timer);reject(new Error(`子进程退出:${code}`));});
        }); return child;
      }
      let child=await start(); const aa=clientFor(`http://127.0.0.1:${port}/api`),bb=clientFor(`http://127.0.0.1:${port}/api`);
      Object.assign(aa,{cookie:a.cookie,token:a.token});Object.assign(bb,{cookie:b.cookie,token:b.token});
      try {
        const tomorrow=dateOffset(localDate(new Date()),1),body=input(roomA,2,tomorrow);
        const reservation=await reserve(aa,body),waiting=await join(bb,body);
        child.kill();await once(child,'exit');child=await start();
        assert.equal((await aa.request('DELETE',`/reservations/${reservation.id}`)).data.promotionPerformed,true);
        child.kill();await once(child,'exit');child=await start();
        const state=(await bb.request('GET','/me/state')).data;
        assert.equal(state.reservations.length,1);assert.equal(state.notifications[0].waitlistId,waiting.id);
        logs.push({event:'process_restart_waitlist',passed:true,reservationId:state.reservations[0].id});
      } finally {child.kill();await once(child,'exit');}
    });
    await runCase(t, '32 预约配额已满仍可加入其他时段候补', async () => {
      await reserve(a);
      for(const slot of [3,4,5])await reserve(b,input(roomB,slot));
      assert.equal((await b.request('GET','/me/state')).data.futureReservationCount,3);
      assert.equal((await b.request('POST','/waitlists',input())).status,201);
    });
    await runCase(t, '33 已过期候补退出有效配额', async () => {
      await occupySix(a,c);for(const slot of [1,2,3,4,5])await join(b,input(roomA,slot));
      now=slotTimes(day,1).waitlistClosesAt;
      assert.equal((await b.request('GET','/me/state')).data.activeWaitlistCount,4);
      assert.equal((await b.request('POST','/waitlists',input(roomA,6))).status,201);
      assert.equal((await b.request('GET','/me/state')).data.activeWaitlistCount,5);
      assert.equal((await b.request('GET','/me/waitlists?scope=history')).data.items[0].status,'expired');
    });
    await runCase(t, '34 并发入队后按服务器序号逐个递补', async () => {
      const candidates=accounts.slice(1);
      for(let batch=0;batch<5;batch++) {
        await clearBusiness();let reservation=await reserve(a),holder=a;
        const joined=await Promise.all(candidates.map(client=>client.request('POST','/waitlists',input())));
        assert.deepEqual(joined.map(r=>r.status),Array(7).fill(201));
        const order=(await owner.query("SELECT user_id,queue_order FROM waitlist_entries WHERE status='waiting' ORDER BY queue_order")).rows;
        assert.equal(order.length,7);
        for(const entry of order){
          const cancelled=await holder.request('DELETE',`/reservations/${reservation.id}`);assert.equal(cancelled.data.promotionPerformed,true);
          holder=candidates.find(client=>client.user.id===entry.user_id);
          reservation=(await holder.request('GET','/me/state')).data.reservations[0];assert.ok(reservation);
        }
        assert.equal(Number((await owner.query("SELECT count(*) FROM waitlist_entries WHERE status='promoted'")).rows[0].count),7);
        logs.push({event:'queue_order_verified',batch,order});
      }
    });
    await runCase(t, '35 成功、业务回滚及完整重试后释放协调锁', async () => {
      for(const mode of ['success','rollback','retry']) {
        const metrics={};let pid,runs=0;
        const operation=transaction(backend.pool,async client=>{
          pid=(await client.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
          assert.ok(Number((await client.query("SELECT count(*) FROM pg_locks WHERE pid=pg_backend_pid() AND locktype='advisory'")).rows[0].count)>0);
          await client.query("INSERT INTO notifications(user_id,type,message)VALUES($1,'WAITLIST_ENDED',$2)",[a.user.id,mode]);
          if(mode==='rollback')throw new BusinessError(409,'WAITLIST_QUOTA_REACHED','controlled rollback');
          if(mode==='retry') {
            await client.query('SELECT capacity FROM rooms WHERE id=$1',[roomA]);
            if(++runs<3)await owner.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1',[roomA]);
            await client.query('UPDATE rooms SET capacity=capacity+1 WHERE id=$1',[roomA]);
          }
        },{metrics,coordinationKeys:['verification:second','verification:first','verification:second']});
        if(mode==='rollback')await assert.rejects(operation,{status:409});else await operation;
        assert.equal(Number((await owner.query("SELECT count(*) FROM pg_locks WHERE pid=$1 AND locktype='advisory'",[pid])).rows[0].count),0);
        assert.equal(Number((await owner.query('SELECT count(*) FROM notifications WHERE message=$1',[mode])).rows[0].count),mode==='rollback'?0:1);
        if(mode==='retry')assert.equal(metrics.attempts,3);
        logs.push({event:'coordination_release_verified',mode,metrics,passed:true});
      }
    });
    await runCase(t, '36 协调锁等待超时返回503且释放已取得的锁', async () => {
      await reserve(a);const blocker=await owner.connect();
      const key=`waitlist:slot:${roomA}:${day}:2`;
      try {
        await blocker.query('SELECT pg_advisory_lock(hashtextextended($1,60012026))',[key]);
        const result=await b.request('POST','/waitlists',input());
        assert.equal(result.status,503);assert.equal(result.data.code,'TRANSACTION_RETRY_EXHAUSTED');
        assert.equal(result.headers.get('retry-after'),'1');
        assert.equal(Number((await owner.query('SELECT count(*) FROM waitlist_entries')).rows[0].count),0);
        const locks=await owner.query("SELECT count(*) FROM pg_locks l JOIN pg_stat_activity s ON s.pid=l.pid WHERE l.locktype='advisory' AND s.datname=current_database() AND s.usename='web06_test_app'");
        assert.equal(Number(locks.rows[0].count),0);
      } finally {await blocker.query('SELECT pg_advisory_unlock_all()');blocker.release();}
      assert.equal((await b.request('POST','/waitlists',input())).status,201);
      logs.push({event:'coordination_timeout_verified',status:503,retryAfter:1,subsequentStatus:201,passed:true});
    });
    await runCase(t, '37 两个后端实例共用数据库协调同一候补队列', async () => {
      await reserve(a);const second=await createApp(config,{clock:()=>new Date(now),validateResponses:true,logger:r=>logs.push({case:currentCase,...r})});
      const other=second.app.listen(0,'127.0.0.1');await once(other,'listening');
      try {
        const candidates=accounts.slice(1).map((client,i)=>{
          if(i%2===0)return client;
          const copy=clientFor(`http://127.0.0.1:${other.address().port}/api`);copy.cookie=client.cookie;copy.token=client.token;return copy;
        });
        assert.deepEqual((await Promise.all(candidates.map(client=>client.request('POST','/waitlists',input())))).map(r=>r.status),Array(7).fill(201));
        assert.equal(Number((await owner.query('SELECT count(*) FROM waitlist_entries')).rows[0].count),7);
      } finally {other.closeIdleConnections();await new Promise(resolve=>other.close(resolve));await second.close();}
    });
    const unexpected=logs.filter(r=>r.event==='internal_error'&&r.case!=='17 通知写入故障时整个取消与递补回滚');
    assert.equal(unexpected.length,0,JSON.stringify(unexpected));
  } finally {
    if(listener){listener.closeIdleConnections();await new Promise(resolve=>listener.close(resolve));}if(backend)await backend.close();
    const environment=(await owner.query('SELECT version(),current_database() AS database')).rows[0];await owner.end();
    const sourceHashes={};for(const folder of ['src','../database','test'])for(const name of (await readdir(new URL(`../${folder}/`, import.meta.url), { withFileTypes: true })).filter(entry => entry.isFile()).map(entry => entry.name)) sourceHashes[`${folder}/${name}`]=createHash('sha256').update(await readFile(new URL(`../${folder}/${name}`,import.meta.url))).digest('hex');
    const dir=fileURLToPath(new URL('../evidence/第二层/',import.meta.url));await mkdir(dir,{recursive:true});
    await writeFile(`${dir}${batch}.json`,JSON.stringify({batch,environment:{node:process.version,platform:process.platform,dependencyPath:await realpath(new URL('../node_modules/',import.meta.url)),...environment},sourceHashes,
      scope:'第二层真实HTTP与PostgreSQL测试；资格异常及通知故障由测试夹具构造，时间边界使用注入时钟，独立进程重启使用服务器时间',cases,requests,logs},null,2));
  }
});
