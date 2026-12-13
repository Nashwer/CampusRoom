export function loadConfig(env = process.env) {
  if (!env.DATABASE_URL) throw new Error('请配置 DATABASE_URL');
  if (!env.SESSION_SECRET || Buffer.byteLength(env.SESSION_SECRET) < 32 || env.SESSION_SECRET.startsWith('REPLACE_')) {
    throw new Error('SESSION_SECRET 需要至少32字节的随机密钥');
  }
  const origins = (env.ALLOWED_ORIGINS ?? '').split(',').filter(Boolean).map(value => {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== value) throw new Error('ALLOWED_ORIGINS 需要填写完整来源');
    return value;
  });
  if (!origins.length) throw new Error('请配置 ALLOWED_ORIGINS');
  const port = Number(env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 需要为有效端口');
  if (env.COOKIE_SECURE && !['true', 'false'].includes(env.COOKIE_SECURE)) throw new Error('COOKIE_SECURE 取值为 true 或 false');
  return { databaseUrl: env.DATABASE_URL, sessionSecret: env.SESSION_SECRET, origins, port,
    host: env.HOST ?? '127.0.0.1', cookieSecure: env.COOKIE_SECURE === 'true' };
}
