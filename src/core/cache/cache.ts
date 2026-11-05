import { getRedis, redisOnline } from '../../config/redis.js';
import { logger } from '../../config/logger.js';

/** Read-through cache. Keys are grouped under tags so a publish/update can drop every dependent key at once. */
export async function cached<T>(key: string, ttlSec: number, load: () => Promise<T>, tags: string[] = []): Promise<T> {
  if (!redisOnline()) return load();
  const redis = getRedis();
  try {
    const hit = await redis.get(`c:${key}`);
    if (hit !== null) return JSON.parse(hit) as T;
  } catch (err) {
    logger.warn({ err, key }, 'Cache read failed');
  }
  const value = await load();
  try {
    const multi = redis.multi().set(`c:${key}`, JSON.stringify(value), 'EX', ttlSec);
    for (const tag of tags) multi.sadd(`ctag:${tag}`, `c:${key}`).expire(`ctag:${tag}`, 86400);
    await multi.exec();
  } catch (err) {
    logger.warn({ err, key }, 'Cache write failed');
  }
  return value;
}

export async function invalidateTags(...tags: string[]): Promise<void> {
  const redis = getRedis();
  try {
    for (const tag of tags) {
      const keys = await redis.smembers(`ctag:${tag}`);
      if (keys.length) await redis.del(...keys);
      await redis.del(`ctag:${tag}`);
    }
  } catch (err) {
    logger.warn({ err, tags }, 'Cache invalidation failed');
  }
}

export async function invalidateKeys(...keys: string[]): Promise<void> {
  if (!keys.length) return;
  try {
    await getRedis().del(...keys.map((k) => `c:${k}`));
  } catch (err) {
    logger.warn({ err, keys }, 'Cache invalidation failed');
  }
}
