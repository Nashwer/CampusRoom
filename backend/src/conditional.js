import { createHash } from 'node:crypto';
import fresh from 'fresh';
export function sendSnapshot(req, res, body) {
  const digest = createHash('sha256').update(JSON.stringify([req.user.id, req.originalUrl, body])).digest('base64url');
  const etag = `"${digest}"`;
  res.set({ ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' });
  // 来源服务器按If-None-Match复核当前表示，Fetch附加的no-cache仍允许返回验证结果。
  // 复用Express使用的fresh库完成弱标签、列表及通配符匹配。
  if (fresh({ 'if-none-match': req.get('If-None-Match') }, { etag })) return res.status(304).end();
  return res.json(body);
}
