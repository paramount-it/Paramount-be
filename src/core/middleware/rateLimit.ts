import type { Request, RequestHandler } from 'express';
import { getRedis, redisOnline } from '../../config/redis.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../http/ApiError.js';

interface Options {
  /** Redis key namespace, e.g. "auth-login". */
  name: string;
  windowSec: number;
  max: number;
  key?: (req: Request) => string;
}

/** Fixed-window limiter backed by Redis so limits hold across API instances. Fails open if Redis is down. */
export function rateLimit({ name, windowSec, max, key }: Options): RequestHandler {
  return async (req, res, next) => {
    const who = key ? key(req) : req.ip || 'unknown';
    const bucket = Math.floor(Date.now() / 1000 / windowSec);
    const redisKey = `rl:${name}:${who}:${bucket}`;
    if (!redisOnline()) return next();
    try {
      const redis = getRedis();
      const count = await redis.incr(redisKey);
      if (count === 1) await redis.expire(redisKey, windowSec);
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', String(Math.max(0, max - count)));
      if (count > max) {
        res.setHeader('Retry-After', String(windowSec));
        return next(ApiError.tooMany());
      }
    } catch (err) {
      logger.warn({ err }, 'Rate limiter unavailable — allowing request');
    }
    next();
  };
}
