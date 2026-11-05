import { Redis } from 'ioredis';
import { env } from './env.js';
import { logger } from './logger.js';

let client: Redis | null = null;

export function getRedis(): Redis {
  if (!client) {
    client = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 3, enableOfflineQueue: true, lazyConnect: false });
    client.on('error', (err) => logger.error({ err }, 'Redis error'));
  }
  return client;
}

/** False while the connection is down, so optional uses (cache, rate limits) skip Redis instead of queueing behind reconnects. */
export function redisOnline(): boolean {
  return !['reconnecting', 'close', 'end'].includes(getRedis().status);
}

/** Tests inject an in-memory implementation (ioredis-mock). */
export function setRedis(r: Redis): void {
  client = r;
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit().catch(() => undefined);
    client = null;
  }
}
