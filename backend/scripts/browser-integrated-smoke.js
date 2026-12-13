import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const backend = fileURLToPath(new URL('../', import.meta.url)),
  frontend = fileURLToPath(new URL('../../frontend/', import.meta.url)),
  at = (rel) => import(pathToFileURL(path.join(backend, rel)));
if (!existsSync(path.join(frontend, 'dist/index.html')))
  throw new Error('Run npm run build in frontend first');
if (!process.env.DATABASE_URL)
  process.loadEnvFile(path.join(backend, '.env.test'));
const { createApp } = await at('src/app.js'),
  { createPool } = await at('src/db.js'),
  { loadConfig } = await at('src/config.js');
const config = loadConfig(),
  database = new URL(config.databaseUrl).pathname;
if (
  !/^\/web06_(test|repro_[0-9]+)$/.test(database) ||
  new URL(process.env.DATABASE_INIT_URL).pathname !== database
)
  throw new Error('Dedicated test or reproduction database required');
const batch = new Date().toISOString().replace(/[:.]/g, '-');
const runtime = path.resolve(process.env.WEB06_RUNTIME ?? 'D:/web06-runtime'),
  evidence = fileURLToPath(new URL('../evidence/交付验收/', import.meta.url));
if (/^c:/i.test(runtime)) throw new Error('Use a runtime outside C drive');
await mkdir(evidence, { recursive: true });
process.env.TEMP = path.join(runtime, 'browser-temp');
process.env.TMP = process.env.TEMP;
await mkdir(process.env.TEMP, { recursive: true });
const require = createRequire(path.join(frontend, 'package.json')),
  { chromium, expect } = require('@playwright/test');
const owner = createPool(process.env.DATABASE_INIT_URL),
  http = [],
  errors = [],
  checks = [],
  prefix = `ui_${Date.now()}`;
const room = (
  await owner.query(
    "INSERT INTO rooms(name,location,capacity) VALUES('ReviewRoom','ReviewLocation',6) RETURNING id",
  )
).rows[0].id;
await owner.query(
  'INSERT INTO weekly_openings SELECT $1,d,s.slot_index FROM generate_series(1,7)d CROSS JOIN slot_definitions s',
  [room],
);
const instance = await createApp(config, {
    validateResponses: true,
    rateLimitMax: 1000,
    logger: () => {},
  }),
  server = instance.app.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;
config.origins.push(origin);
let browser;
const button = (page, name) => page.getByRole('button', { name, exact: true }),
  click = (page, name) => button(page, name).click(),
  slot = (page, time, action) => button(page, `ReviewRoom ${time} ${action}`);
async function register(page, suffix) {
  await page.goto(origin);
  await click(page, '立即注册');
  await page.getByPlaceholder('请输入用户名').fill(prefix + '_' + suffix);
  await page.getByPlaceholder('怎么称呼你？').fill('Review ' + suffix);
  await page.getByPlaceholder('至少 12 位').fill('ReviewOnly-Password-2030');
  await click(page, '注册');
  await page.getByPlaceholder('请输入密码').fill('ReviewOnly-Password-2030');
  await click(page, '登录');
  await expect(page.locator('.account strong')).toHaveText('Review ' + suffix);
}
async function book(page, time, wait = false) {
  await slot(page, time, wait ? '可候补' : '可预约').click();
  await page.getByLabel('使用用途').fill('Review discussion');
  await page.getByLabel('使用人数').fill('3');
  if (wait) await page.getByRole('checkbox').check();
  await click(page, wait ? '加入候补' : '确认预约');
  await expect(slot(page, time, wait ? '候补中' : '我的预约')).toBeVisible();
}
try {
  browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    downloadsPath: runtime,
  });
  const pages = [];
  for (let i = 0; i < 3; i++) {
    const context = await browser.newContext({
        viewport: { width: 1366, height: 860 },
      }),
      page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.url().includes('/api/'))
        http.push({ path: new URL(r.url()).pathname, status: r.status() });
    });
    pages.push(page);
  }
  const [a, b, admin] = pages;
  await register(a, 'a');
  await register(b, 'b');
  await register(admin, 'admin');
  await owner.query("UPDATE users SET role='admin' WHERE username=$1", [
    prefix + '_admin',
  ]);
  await admin.reload();
  await expect(button(admin, '房间管理')).toBeVisible();
  for (const page of [a, b]) {
    await page.getByRole('button', { name: /明天/ }).click();
    await expect(slot(page, '10:00', '可预约')).toBeVisible();
  }
  await book(a, '10:00');
  await book(b, '10:00', true);
  await click(b, '我的预约');
  await expect(b.locator('article').getByText(/第 1 位/)).toBeVisible();
  await click(a, '我的预约');
  await click(a, '取消预约');
  await click(a, '确认取消预约');
  await expect(b.getByText('已预约', { exact: true })).toBeVisible({
    timeout: 10000,
  });
  await b.locator('nav button').filter({ hasText: '站内通知' }).click();
  await expect(b.getByRole('heading', { name: /^候补成功/ })).toBeVisible();
  await click(b, '标记已读');
  await click(b, '仅看未读');
  await expect(b.getByText('暂无记录')).toBeVisible();
  await b.reload();
  await b.getByRole('button', { name: /明天/ }).click();
  await expect(slot(b, '10:00', '我的预约')).toBeVisible();
  checks.push({
    name: 'real_ui_booking_waitlist_promotion_notification_reload',
    passed: true,
  });
  await click(a, '预约日程');
  await slot(a, '12:00', '可预约').click();
  await a.getByLabel('使用用途').fill('REVIEW_RETAIN_PURPOSE');
  await a.route('**/api/reservations', (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ code: 'SLOT_TAKEN', message: 'review conflict' }),
    }),
  );
  await click(a, '确认预约');
  await expect(a.locator('.toast')).toContainText('review conflict');
  await a.unroute('**/api/reservations');
  const formClosed = !(await a.locator('dialog').count());
  if (formClosed) await slot(a, '12:00', '可预约').click();
  const preserved =
    (await a.getByLabel('使用用途').inputValue()) === 'REVIEW_RETAIN_PURPOSE';
  await click(a, '返回');
  checks.push({
    name: '409_draft_observation',
    formClosed,
    purposePreserved: preserved,
  });
  await click(admin, '房间管理');
  const card = admin.locator('article').filter({ hasText: 'ReviewRoom' });
  await click(card, '开放设置');
  await click(admin, '临时封闭');
  const cfg = await a.evaluate(
    async () => await (await fetch('/api/config')).json(),
  );
  const date = new Date(Date.parse(cfg.serverTime) + 8 * 3600000 + 86400000)
    .toISOString()
    .slice(0, 10);
  await admin.getByLabel('封闭日期').fill(date);
  await admin.getByLabel('12:00 – 14:00').check();
  await admin.getByLabel('封闭原因').fill('Review maintenance');
  await click(admin, '预览影响');
  await expect(admin.getByText('将取消的预约 · 0')).toBeVisible();
  await book(a, '12:00');
  await click(admin, '确认提交');
  await expect(admin.getByRole('alert')).toContainText('重新核对');
  await click(admin, '预览影响');
  await expect(admin.getByText('将取消的预约 · 1')).toBeVisible();
  await click(admin, '确认提交');
  await expect(slot(a, '12:00', '未开放')).toBeVisible({ timeout: 10000 });
  await click(card, '开放设置');
  await click(admin, '临时封闭');
  await click(admin, '解除封闭');
  await click(admin, '确认提交');
  await expect(slot(a, '12:00', '可预约')).toBeVisible({ timeout: 10000 });
  checks.push({
    name: 'real_ui_admin_stale_preview_closure_release',
    passed: true,
  });
  await a.screenshot({
    path: path.join(evidence, batch + '-schedule.png'),
    fullPage: true,
  });
  await b.getByRole('button', { name: /明天/ }).click();
  await expect(slot(b, '10:00', '我的预约')).toBeVisible();
  await b.screenshot({
    path: path.join(evidence, batch + '-promoted.png'),
    fullPage: true,
  });
  await click(b, '退出登录');
  await click(b, '确认退出');
  await expect(b.getByPlaceholder('请输入用户名')).toBeVisible();
  checks.push({ name: 'real_ui_logout', passed: true });
  assert.equal(errors.length, 0);
  const hashes = {};
  for (const relative of [
    '../openapi.yaml',
    'src/auth.js',
    'src/db.js',
    'src/waitlist.js',
    'src/app.js',
    'scripts/browser-integrated-smoke.js',
  ])
    hashes[relative] = createHash('sha256')
      .update(await readFile(path.join(backend, relative)))
      .digest('hex');
  const result = {
    batch,
    frontendBaseCommit: '57b76479c7485c02cd07b31fb1b4c9bd88b18cc9',
    sourceHashes: hashes,
    database: database.slice(1),
    browser: browser.version(),
    mock: false,
    checks,
    pageErrors: errors,
    statusCounts: http.reduce(
      (counts, r) => ((counts[r.status] = (counts[r.status] ?? 0) + 1), counts),
      {},
    ),
    http,
  };
  await writeFile(
    path.join(evidence, batch + '-integrated-browser.json'),
    JSON.stringify(result, null, 2),
  );
  console.log(JSON.stringify({ ...result, http: undefined }, null, 2));
} catch (error) {
  if (browser)
    for (const context of browser.contexts())
      for (const page of context.pages())
        await page
          .screenshot({
            path: path.join(
              evidence,
              batch +
                '-failure-' +
                browser.contexts().indexOf(context) +
                '.png',
            ),
          })
          .catch(() => {});
  console.error(error);
  throw error;
} finally {
  if (browser) await browser.close();
  server.closeIdleConnections();
  await new Promise((resolve) => server.close(resolve));
  await instance.close();
  const ids = (
    await owner.query('SELECT id FROM users WHERE username LIKE $1', [
      prefix + '_%',
    ])
  ).rows.map((r) => r.id);
  await owner.query(
    "DELETE FROM user_sessions WHERE sess->>'userId'=ANY($1::text[])",
    [ids],
  );
  await owner.query('DELETE FROM notifications WHERE user_id=ANY($1::uuid[])', [
    ids,
  ]);
  await owner.query('DELETE FROM waitlist_entries WHERE room_id=$1', [room]);
  await owner.query('DELETE FROM reservations WHERE room_id=$1', [room]);
  await owner.query(
    'DELETE FROM closure_slots WHERE closure_id IN(SELECT id FROM closures WHERE room_id=$1)',
    [room],
  );
  await owner.query('DELETE FROM closures WHERE room_id=$1', [room]);
  await owner.query('DELETE FROM weekly_openings WHERE room_id=$1', [room]);
  await owner.query('DELETE FROM rooms WHERE id=$1', [room]);
  await owner.query('DELETE FROM users WHERE id=ANY($1::uuid[])', [ids]);
  await owner.end();
}
