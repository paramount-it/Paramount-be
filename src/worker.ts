import { Worker, type Job } from 'bullmq';
import { logger } from './config/logger.js';
import { connectDb, disconnectDb } from './config/db.js';
import { closeRedis } from './config/redis.js';
import { closeQueues, connection, getQueue } from './core/queue/queue.js';
import { registerListeners } from './modules/index.js';
import { deliverNotification, type NotifyInput } from './modules/notifications/notification.service.js';
import { processMonth } from './modules/hr/payroll/payroll.service.js';
import { exportReport, type ExportJob } from './modules/dashboard/reportExport.js';
import { AuditLog } from './modules/audit/audit.model.js';
import { addMonths, nowIst } from './modules/hr/time.js';
import { runMongoBackup } from './core/backup/mongoBackup.js';
import { finalizeDueAccountDeletions } from './modules/self/accountDeletion.service.js';
import { env } from './config/env.js';

const AUDIT_RETENTION_DAYS = 730;
const SYSTEM = { system: true, user: { id: 'system', email: 'system', name: 'System', role: 'super_admin', sites: [], tv: 0, status: 'Active' } };

const processors: Record<string, (job: Job) => Promise<unknown>> = {
  notifications: async (job) => deliverNotification(job.data as NotifyInput),
  payroll: async (job) => {
    if (job.name === 'monthly-process') return processMonth(addMonths(nowIst().date.slice(0, 7), -1), SYSTEM);
    throw new Error(`Unknown payroll job ${job.name}`);
  },
  reports: async (job) => exportReport(job.data as ExportJob),
  maintenance: async (job) => {
    if (job.name === 'audit-retention') {
      const res = await AuditLog.deleteMany({ at: { $lt: new Date(Date.now() - AUDIT_RETENTION_DAYS * 86400_000) } });
      return { deleted: res.deletedCount };
    }
    if (job.name === 'mongo-backup') {
      if (!env.backupEnabled) return { skipped: true };
      return runMongoBackup();
    }
    if (job.name === 'account-deletion') return finalizeDueAccountDeletions();
    throw new Error(`Unknown maintenance job ${job.name}`);
  },
};

async function main() {
  await connectDb();
  registerListeners();
  const workers = Object.entries(processors).map(([name, fn]) => {
    const w = new Worker(name, fn, {
      connection: connection(),
      concurrency: name === 'notifications' ? 10 : 2,
      // mongodump can take longer than BullMQ's 30s default lock.
      lockDuration: name === 'maintenance' ? 10 * 60_000 : 30_000,
    });
    w.on('failed', (job, err) => logger.error({ err, queue: name, job: job?.name, id: job?.id }, 'Job failed'));
    w.on('completed', (job) => logger.debug({ queue: name, job: job.name, id: job.id }, 'Job done'));
    return w;
  });

  // Repeatable jobs (IST): payroll processing on the 7th at 06:00, audit retention nightly, Mongo dump at midnight.
  await getQueue('payroll').upsertJobScheduler('monthly-process', { pattern: '0 6 7 * *', tz: 'Asia/Kolkata' }, { name: 'monthly-process' });
  await getQueue('maintenance').upsertJobScheduler('audit-retention', { pattern: '30 2 * * *', tz: 'Asia/Kolkata' }, { name: 'audit-retention' });
  await getQueue('maintenance').upsertJobScheduler('account-deletion', { pattern: '15 * * * *', tz: 'Asia/Kolkata' }, { name: 'account-deletion' });
  if (env.backupEnabled) {
    await getQueue('maintenance').upsertJobScheduler('mongo-backup', { pattern: '0 0 * * *', tz: 'Asia/Kolkata' }, { name: 'mongo-backup' });
  } else {
    await getQueue('maintenance').removeJobScheduler('mongo-backup').catch(() => undefined);
  }
  logger.info({ backupEnabled: env.backupEnabled }, 'Worker started');

  const shutdown = async () => {
    logger.info('Worker shutting down');
    await Promise.allSettled(workers.map((w) => w.close()));
    await Promise.allSettled([closeQueues(), closeRedis(), disconnectDb()]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

main().catch((err) => {
  logger.fatal({ err }, 'Worker failed to start');
  process.exit(1);
});
