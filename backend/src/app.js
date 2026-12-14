import express from 'express';
import OpenApiValidator from 'express-openapi-validator';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { createPool, readSnapshot } from './db.js';
import { BusinessError } from './errors.js';
import { sessionMiddleware, accessMiddleware, mountAuthRoutes } from './auth.js';
import { createBookingService } from './booking.js';
import { pagination } from './rules.js';
import { createWaitlistService } from './waitlist.js';
import { createPersonalService } from './personal.js';
import { sendSnapshot } from './conditional.js';
import { createAdminService } from './admin.js';
import * as repo from './repository.js';
import { slots, TIMEZONE, validDate } from './time.js';

export async function createApp(config, { pool = createPool(config.databaseUrl), clock = () => new Date(),
  validateResponses = false, logger = record => console.log(JSON.stringify(record)), rateLimitMax, onAttempt } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('query parser', 'simple');
  app.use((req, res, next) => {
    const started = performance.now(); req.requestId = randomUUID(); req.transactionMetrics = {};
    res.set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    res.on('finish', () => logger({ event: 'http_request', requestId: req.requestId, method: req.method,
      path: req.path, status: res.statusCode, durationMs: Number((performance.now() - started).toFixed(3)),
      transaction: Object.keys(req.transactionMetrics).length ? req.transactionMetrics : undefined }));
    next();
  });
  const { middleware, store } = sessionMiddleware(pool, config);
  app.use('/api', middleware, accessMiddleware(pool, config));
  app.use(express.json({ limit: '16kb', strict: true }));
  app.use(OpenApiValidator.middleware({ apiSpec: fileURLToPath(new URL('../../openapi.yaml', import.meta.url)),
    validateApiSpec: true, validateRequests: { coerceTypes: false, removeAdditional: false, allowUnknownQueryParameters: false },
    validateResponses, validateSecurity: false, serDes: [], fileUploader: false,
    formats: { date: { type: 'string', validate: validDate } } }));
  await mountAuthRoutes(app, pool, config, { rateLimitMax });
  const booking = createBookingService(pool, { clock, onAttempt });
  const waitlist = createWaitlistService(pool, { clock, onAttempt });
  const personal = createPersonalService(pool, { clock, onAttempt });
  const admin = createAdminService(pool, { secret: config.sessionSecret, clock, onAttempt });
  app.get('/api/admin/rooms', async (req, res) => res.json(await admin.list(req.query)));
  app.post('/api/admin/rooms', async (req, res) => res.status(201).json(await admin.create(req.body, req.transactionMetrics)));
  app.patch('/api/admin/rooms/:roomId', async (req, res) => res.json(await admin.update(req.params.roomId, req.body, req.transactionMetrics)));
  app.delete('/api/admin/rooms/:roomId', async (req, res) => { await admin.remove(req.params.roomId, req.transactionMetrics); res.status(204).end(); });
  app.get('/api/admin/rooms/:roomId/weekly-openings', async (req, res) => res.json(await admin.weekly(req.params.roomId)));
  app.get('/api/admin/rooms/:roomId/closures', async (req, res) => res.json(await admin.closures(req.params.roomId, req.query)));
  app.post('/api/admin/rooms/:roomId/availability-changes/preview', async (req, res) => res.json(await admin.preview(req.user.id, req.params.roomId, req.body)));
  app.post('/api/admin/rooms/:roomId/availability-changes', async (req, res) => res.json(await admin.commit(req.user.id, req.params.roomId, req.body, req.transactionMetrics)));
  app.get('/api/config', (req, res) => res.json({ timezone: TIMEZONE, serverTime: clock().toISOString(),
    bookingWindowDays: 7, maxFutureReservations: 3, maxActiveWaitlists: 5, waitlistCutoffMinutes: 30, pollIntervalSeconds: 3, slots }));
  app.get('/api/rooms', async (req, res) => res.json(await readSnapshot(pool, client => repo.listRooms(client, pagination(req.query)))));
  app.get('/api/rooms/:roomId', async (req, res) => {
    const room = await repo.findRoom(pool, req.params.roomId);
    if (!room) throw new BusinessError(404, 'NOT_FOUND', '请刷新列表后选择有效房间');
    res.json(repo.roomDto(room));
  });
  app.get('/api/schedule', async (req, res) => sendSnapshot(req, res, await booking.schedule(req.user.id, req.query)));
  app.get('/api/me/state', async (req, res) => sendSnapshot(req, res, await personal.state(req.user.id)));
  app.get('/api/me/reservations', async (req, res) => res.json(await booking.list(req.user.id, req.query)));
  app.get('/api/me/waitlists', async (req, res) => res.json(await waitlist.list(req.user.id, req.query)));
  app.get('/api/notifications', async (req, res) => res.json(await personal.notifications(req.user.id, req.query)));
  app.patch('/api/notifications/:notificationId', async (req, res) => res.json(await personal.markRead(req.user.id, req.params.notificationId, req.transactionMetrics)));
  app.post('/api/waitlists', async (req, res) => {
    if (!req.body.purpose.trim()) throw new BusinessError(400, 'VALIDATION_ERROR', '请填写预约用途');
    res.status(201).json(await waitlist.join(req.user.id, req.body, req.transactionMetrics));
  });
  app.delete('/api/waitlists/:waitlistId', async (req, res) => res.json(await waitlist.leave(req.user.id, req.params.waitlistId, req.transactionMetrics)));
  app.post('/api/reservations', async (req, res) => {
    if (!req.body.purpose.trim()) throw new BusinessError(400, 'VALIDATION_ERROR', '请填写预约用途');
    res.status(201).json(await booking.create(req.user.id, req.body, req.transactionMetrics));
  });
  app.patch('/api/reservations/:reservationId', async (req, res) => {
    if (req.body.purpose !== undefined && !req.body.purpose.trim()) throw new BusinessError(400, 'VALIDATION_ERROR', '请填写预约用途');
    res.json(await booking.update(req.user.id, req.params.reservationId, req.body, req.transactionMetrics));
  });
  app.delete('/api/reservations/:reservationId', async (req, res) => res.json(await booking.cancel(req.user.id, req.params.reservationId, req.transactionMetrics)));
  app.use(express.static(fileURLToPath(new URL('../../frontend/dist/', import.meta.url)), { index: 'index.html', etag: true }));
  app.use((req, res) => res.status(404).json({ code: 'NOT_FOUND', message: '请确认接口路径及当前实现范围' }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof BusinessError) {
      if (error.code === 'TRANSACTION_RETRY_EXHAUSTED') res.set('Retry-After', '1');
      return res.status(error.status).json({ code: error.code, message: error.message });
    }
    if (error.status === 404) return res.status(404).json({ code: 'NOT_FOUND', message: '请确认接口路径' });
    if (error.status && error.status < 500) return res.status(400).json({ code: 'VALIDATION_ERROR', message: '请检查请求格式及参数' });
    logger({ event: 'internal_error', requestId: req.requestId, message: error.message });
    res.status(500).json({ code: 'INTERNAL_ERROR', message: '服务处理遇到问题，请稍后重试' });
  });
  return { app, pool, store, booking, waitlist, personal, async close() { store.close(); await pool.end(); } };
}
