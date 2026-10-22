import type { RequestHandler } from 'express';
import { getRedis } from '../../config/redis.js';
import { ApiError } from '../http/ApiError.js';

const TTL_SEC = 24 * 3600;

/**
 * Replays the first response for a repeated `Idempotency-Key` (per user + route), so a double-clicked
 * "Pay" or a retried request cannot run twice. Requests without the header pass through.
 */
export function idempotent(): RequestHandler {
  return async (req, res, next) => {
    const key = req.get('Idempotency-Key');
    if (!key) return next();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(key)) return next(ApiError.badRequest('Invalid Idempotency-Key'));
    const redisKey = `idem:${req.user?.id ?? 'anon'}:${req.method}:${req.baseUrl}${req.path}:${key}`;
    const redis = getRedis();
    const claimed = await redis.set(redisKey, JSON.stringify({ state: 'pending' }), 'EX', TTL_SEC, 'NX');
    if (!claimed) {
      const prev = JSON.parse((await redis.get(redisKey)) ?? '{}');
      if (prev.state === 'pending') return next(ApiError.conflict('This request is already being processed'));
      res.setHeader('Idempotent-Replay', 'true');
      return res.status(prev.status).json(prev.body);
    }
    const json = res.json.bind(res);
    res.json = (body: unknown) => {
      const store = res.statusCode < 500
        ? redis.set(redisKey, JSON.stringify({ state: 'done', status: res.statusCode, body }), 'EX', TTL_SEC)
        : redis.del(redisKey);
      store.catch(() => undefined);
      return json(body);
    };
    res.on('close', () => {
      if (!res.writableFinished) redis.del(redisKey).catch(() => undefined);
    });
    next();
  };
}
