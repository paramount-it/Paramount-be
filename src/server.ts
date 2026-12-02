import { createServer } from 'node:http';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDb, disconnectDb } from './config/db.js';
import { closeRedis, getRedis } from './config/redis.js';
import { closeQueues } from './core/queue/queue.js';
import { createApp } from './app.js';
import { seedRoles } from './modules/rbac/rbac.service.js';

async function main() {
  await connectDb();
  getRedis();
  const server = createServer(createApp());
  // Profile download and large CMS payloads need more than the Node 60s default we used before.
  server.headersTimeout = 70_000;
  server.requestTimeout = 180_000;
  server.listen(env.PORT, () => logger.info(`API listening on http://localhost:${env.PORT}`));
  // Inserts roles added since the last deploy (existing roles keep their edited permissions); runs after
  // listen so a cold start isn't delayed.
  seedRoles().catch((err) => logger.error({ err }, 'Role sync failed'));

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'Shutting down');
    const force = setTimeout(() => process.exit(1), 15_000).unref();
    server.close(async () => {
      await Promise.allSettled([closeQueues(), closeRedis(), disconnectDb()]);
      clearTimeout(force);
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'Unhandled rejection'));
}

main().catch((err) => {
  logger.fatal({ err }, 'Failed to start');
  process.exit(1);
});
