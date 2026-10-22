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
