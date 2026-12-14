import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { localDate, dateOffset } from '../src/time.js';
import { performance } from 'node:perf_hooks';

process.loadEnvFile(new URL('../.env.test', import.meta.url));
const config = loadConfig();
if (new URL(config.databaseUrl).pathname !== '/web06_test') throw new Error('浏览器验收限于独立测试库');
const runtime = path.resolve(process.env.WEB06_RUNTIME ?? 'D:/web06-runtime');
if (/^c:/i.test(runtime)) throw new Error('浏览器临时目录请放在C盘以外');
const temp = path.join(runtime, 'browser-temp'); await mkdir(temp, { recursive: true });
process.env.TEMP = temp; process.env.TMP = temp;
const { chromium } = await import('playwright');
const logs = [], results = [], browserErrors = [];
const backend = await createApp(config, { validateResponses: true, logger: record => logs.push(record) });
const server = backend.app.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`; config.origins.push(origin);
let browser;
const batch = new Date().toISOString().replace(/[:.]/g, '-');
try {
  // 使用本机已有Edge，浏览器安装包由用户现有环境提供。
  browser = await chromium.launch({ channel: 'msedge', headless: true, downloadsPath: path.join(runtime, 'browser-downloads') });
  const contexts = await Promise.all([browser.newContext(), browser.newContext()]);
  const pages = await Promise.all(contexts.map(c => c.newPage()));
  const suffix = Date.now();
  for (let i = 0; i < 2; i++) {
    pages[i].on('pageerror', error => browserErrors.push(error.message));
    await pages[i].goto(`${origin}/api/config`);
    const result = await pages[i].evaluate(async ({ username, index }) => {
      const send = async (method, path, body, token) => {
        const response = await fetch(`/api${path}`, { method, headers: body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': token } : {}, body: body ? JSON.stringify(body) : undefined });
        return { status: response.status, data: await response.json() };
      };
      const session = await send('GET', '/auth/session');
      const registered = await send('POST', '/auth/register', { username, displayName: `浏览器账号${index}`, password: 'BrowserOnly-Password-2026' }, session.data.csrfToken);
      const loggedIn = await send('POST', '/auth/login', { username, password: 'BrowserOnly-Password-2026' }, session.data.csrfToken);
      window.csrfToken = loggedIn.data.csrfToken;
      return { registered: registered.status, loggedIn: loggedIn.status, userId: loggedIn.data.user?.id, cookieVisibleToScript: document.cookie };
    }, { username: `browser_${suffix}_${i}`, index: i });
    assert.equal(result.registered, 201); assert.equal(result.loggedIn, 200); assert.equal(result.cookieVisibleToScript, '');
    const cookie = (await contexts[i].cookies()).find(c => c.name === 'room_session');
    assert.ok(cookie.httpOnly); assert.equal(cookie.sameSite, 'Lax'); results.push({ account: i, ...result });
  }
  const day = dateOffset(localDate(new Date()), 1);
  const call = (page, method, endpoint, body) => page.evaluate(async ({ method, endpoint, body }) => {
    const headers = method === 'GET' ? {} : { 'X-CSRF-Token': window.csrfToken };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(`/api${endpoint}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json(), etag: response.headers.get('etag') };
  }, { method, endpoint, body });
  const schedule = await call(pages[0], 'GET', `/schedule?date=${day}`); assert.equal(schedule.status, 200);
  const room = schedule.data.items[0].room;
  const body = { roomId: room.id, date: day, slotIndex: 6, attendees: 2, purpose: '浏览器双账号接口验收' };
  // 重复执行时选择其他空闲节次。
  const available = schedule.data.items.flatMap(item => item.cells.filter(cell => cell.canReserve).map(cell => ({ roomId: item.room.id, slotIndex: cell.slotIndex }))).at(-1);
  assert.ok(available, '测试日需要一个空闲节次'); Object.assign(body, available);
  const created = await call(pages[0], 'POST', '/reservations', body); assert.equal(created.status, 201);
  const id = created.data.reservation.id;
  const occupied = await call(pages[1], 'GET', `/schedule?date=${day}`);
  assert.equal(occupied.data.items.find(item => item.room.id === body.roomId).cells[body.slotIndex - 1].state, 'occupied');
  const denied = await call(pages[1], 'DELETE', `/reservations/${id}`); assert.equal(denied.status, 403);
  const conflict = await call(pages[1], 'POST', '/reservations', body); assert.equal(conflict.data.code, 'SLOT_TAKEN');
  const waiting = await call(pages[1], 'POST', '/waitlists', body); assert.equal(waiting.status, 201);
  await pages[1].evaluate(async () => {
    const config = await (await fetch('/api/config')).json();
    window.pollIntervalMs = config.pollIntervalSeconds * 1000;
    window.pollSamples = []; window.pollRunning = true;
    const response = await fetch('/api/me/state');
    window.currentState = await response.json(); window.stateTag = response.headers.get('etag');
    async function poll() {
      try {
        const response = await fetch('/api/me/state', { headers: { 'If-None-Match': window.stateTag } });
        const text = await response.text();
        window.pollSamples.push({ status: response.status, bodyBytes: new TextEncoder().encode(text).length });
        if (response.status === 200) { window.currentState = JSON.parse(text); window.stateTag = response.headers.get('etag'); }
      } catch (error) { window.pollError = error.message; }
      if (window.pollRunning) window.pollTimer = setTimeout(poll, window.pollIntervalMs);
    }
    window.pollTimer = setTimeout(poll, window.pollIntervalMs);
  });
  await pages[1].waitForFunction(() => window.pollSamples.some(sample => sample.status === 304), { timeout: 12000 });
  const cancelledAt = performance.now();
  const cancelled = await call(pages[0], 'DELETE', `/reservations/${id}`); assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.promotionPerformed, true);
  await pages[1].waitForFunction(() => window.currentState.reservations.length === 1 && window.currentState.notifications.some(n => n.type === 'WAITLIST_PROMOTED'), { timeout: 12000 });
  const resultDelayMs = Number((performance.now() - cancelledAt).toFixed(3));
  const polled = await pages[1].evaluate(() => {
    window.pollRunning = false; clearTimeout(window.pollTimer);
    return { state: window.currentState, samples: window.pollSamples, intervalMs: window.pollIntervalMs, error: window.pollError };
  });
  assert.equal(polled.intervalMs, 3000); assert.equal(polled.error, undefined);
  assert.ok(polled.samples.some(sample => sample.status === 304 && sample.bodyBytes === 0));
  const promotedId = polled.state.reservations[0].id;
  assert.equal(polled.state.notifications[0].waitlistId, waiting.data.id);
  assert.equal(polled.state.notifications[0].reservationId, promotedId);
  results.push({ scenario: '浏览器按配置的3秒间隔查询个人快照，304复用正文，取消后获取递补结果', passed: true,
    intervalMs: polled.intervalMs, resultDelayMs, samples: polled.samples });
  await pages[1].reload();
  const me = await call(pages[1], 'GET', '/me/reservations'); assert.equal(me.data.items[0].id, promotedId);
  const session = await call(pages[1], 'GET', '/auth/session'); assert.equal(session.data.user.id, results[1].userId);
  assert.equal(browserErrors.length, 0); assert.equal(logs.filter(r => r.event === 'internal_error').length, 0);
  results.push({ scenario: 'A预约，B候补，A取消后B自动取得预约，刷新后查询', passed: true,
    firstReservationId: id, promotedReservationId: promotedId, date: day });
  console.log(JSON.stringify({ passed: true, browser: browser.version(), scenarios: results.length }));
} finally {
  const browserVersion = browser?.version(); await browser?.close();
  server.closeIdleConnections(); await new Promise(resolve => server.close(resolve)); await backend.close();
  const dir = fileURLToPath(new URL('../evidence/第二层/', import.meta.url)); await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, `${batch}-browser.json`), JSON.stringify({ batch, browser: browserVersion,
    scope: '已有Microsoft Edge的两个隔离浏览器上下文，通过fetch调用真实接口；页面业务UI由甲后续联调',
    results, browserErrors, logs }, null, 2));
}
