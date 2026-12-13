import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { fail } from './errors.js';
export const previewLifetimeMs = 10 * 60 * 1000;
export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
export function stalePreview() { fail(409, 'PREVIEW_STALE', '影响清单已变化，请重新预览确认'); }
export function createPreviewTokens(secret) {
  const sign = encoded => createHmac('sha256', secret).update('availability-preview:').update(encoded).digest();
  return {
    issue(binding, now) {
      const expires = now.getTime() + previewLifetimeMs;
      const encoded = Buffer.from(JSON.stringify({ ...binding, expires })).toString('base64url');
      return { token: `${encoded}.${sign(encoded).toString('base64url')}`, expiresAt: new Date(expires).toISOString() };
    },
    verify(token, expected, now) {
      const parts = token.split('.');
      if (parts.length !== 2 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) stalePreview();
      const signature = Buffer.from(parts[1], 'base64url'), actual = sign(parts[0]);
      if (signature.length !== actual.length || !timingSafeEqual(signature, actual)) stalePreview();
      let payload;
      try { payload = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { stalePreview(); }
      if (!payload || !Number.isSafeInteger(payload.expires) || now.getTime() >= payload.expires) stalePreview();
      for (const [key, value] of Object.entries(expected)) if (payload[key] !== value) stalePreview();
      return payload;
    }
  };
}
