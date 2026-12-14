import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import argon2 from 'argon2';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { rateLimit } from 'express-rate-limit';
import * as repo from './repository.js';
import { transaction } from './db.js';
import { fail } from './errors.js';
const TTL = 8 * 3600000;
export const passwordOptions = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 };
export function sessionMiddleware(pool, config) {
  const Store = connectPgSimple(session);
  const store = new Store({ pool, tableName: 'user_sessions', createTableIfMissing: false, disableTouch: true });
  return { store, middleware: session({ name: 'room_session', secret: config.sessionSecret, store,
    resave: false, saveUninitialized: false, cookie: { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, maxAge: TTL, path: '/' } }) };
}
function ensureToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = randomBytes(32).toString('hex');
    req.session.absoluteExpiresAt = new Date(Date.now() + TTL).toISOString();
    return true;
  }
  return false;
}
function csrf(req, config) {
  const token = req.get('X-CSRF-Token'), expected = req.session.csrfToken;
  if (!token || !expected || Buffer.byteLength(token) !== Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(token), Buffer.from(expected))) {
    fail(403, 'CSRF_INVALID', '请刷新登录状态后重试');
  }
  let origin;
  try {
    if (req.get('Origin')) origin = new URL(req.get('Origin')).origin === req.get('Origin') ? req.get('Origin') : null;
    else if (req.get('Referer')) origin = new URL(req.get('Referer')).origin;
  } catch { origin = null; }
  if (!config.origins.includes(origin)) fail(403, 'CSRF_INVALID', '请从配置的应用来源提交请求');
}
export function accessMiddleware(pool, config) {
  const publicRoutes = new Set(['GET /config', 'GET /auth/session', 'POST /auth/register', 'POST /auth/login']);
  return async (req, res, next) => {
    try {
      if (req.session.absoluteExpiresAt && Date.parse(req.session.absoluteExpiresAt) <= Date.now()) {
        await promisify(req.session.destroy.bind(req.session))();
        fail(401, 'AUTH_REQUIRED', '请登录后继续操作');
      }
      req.user = req.session.userId ? await repo.findUser(pool, req.session.userId) : null;
      if (!publicRoutes.has(`${req.method} ${req.path}`) && !req.user) fail(401, 'AUTH_REQUIRED', '请登录后继续操作');
      if (req.path.toLowerCase().startsWith('/admin/') && req.user?.role !== 'admin') fail(403, 'FORBIDDEN', '请使用管理员账号');
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) csrf(req, config);
      next();
    } catch (error) { next(error); }
  };
}
function sessionDto(req, user) { return { user: user ? repo.userDto(user) : null, csrfToken: req.session.csrfToken, expiresAt: req.session.absoluteExpiresAt }; }
export async function mountAuthRoutes(app, pool, config, { rateLimitMax = 30 } = {}) {
  // 未命中账号同样执行一次Argon2验证，统一认证错误响应。
  const dummyHash = await argon2.hash(randomBytes(32), passwordOptions);
  const limiter = rateLimit({ windowMs: 60000, limit: rateLimitMax, standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ code: 'RATE_LIMITED', message: '操作频率较高，请稍后再试' }) });
  app.get('/api/auth/session', async (req, res) => {
    if (ensureToken(req)) await promisify(req.session.save.bind(req.session))();
    res.json(sessionDto(req, req.user));
  });
  app.post('/api/auth/register', limiter, async (req, res) => {
    if (!req.body.displayName.trim()) fail(400, 'VALIDATION_ERROR', '请填写显示名称');
    const hash = await argon2.hash(req.body.password, passwordOptions);
    const user = await transaction(pool, client => repo.insertUser(client, req.body, hash), { metrics: req.transactionMetrics });
    res.status(201).json(repo.userDto(user));
  });
  app.post('/api/auth/login', limiter, async (req, res) => {
    const user = await repo.findLogin(pool, req.body.username);
    const valid = await argon2.verify(user?.password_hash ?? dummyHash, req.body.password);
    if (!user || !valid) fail(401, 'INVALID_CREDENTIALS', '请核对账号与密码');
    await promisify(req.session.regenerate.bind(req.session))();
    ensureToken(req);
    req.session.userId = user.id;
    await promisify(req.session.save.bind(req.session))();
    res.json(sessionDto(req, user));
  });
  app.post('/api/auth/logout', async (req, res) => {
    await promisify(req.session.destroy.bind(req.session))();
    res.cookie('room_session', '', { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/', maxAge: 0 });
    res.status(204).end();
  });
}
