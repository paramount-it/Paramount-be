import { Queue, type JobsOptions } from 'bullmq';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

export const QUEUE_NAMES = ['notifications', 'payroll', 'reports', 'maintenance'] as const;
export type QueueName = (typeof QUEUE_NAMES)[number];

const queues = new Map<QueueName, Queue>();
export const connection = () => ({ url: env.REDIS_URL, maxRetriesPerRequest: null });

export function getQueue(name: QueueName): Queue {
  let q = queues.get(name);
  if (!q) {
    q = new Queue(name, {
      connection: connection(),
      defaultJobOptions: { attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 500, removeOnFail: 1000 },
    });
    queues.set(name, q);
  }
  return q;
}

/**
 * Queues a job for the worker. When queues are disabled (tests / single-process setups) the inline
 * fallback runs immediately so behaviour stays the same.
 */
export async function enqueue<T>(name: QueueName, job: string, data: T, inline: () => Promise<unknown>, opts?: JobsOptions) {
  if (!env.queueEnabled) {
    await inline();
    return;
  }
  try {
    await getQueue(name).add(job, data, opts);
  } catch (err) {
    logger.warn({ err, name, job }, 'Queue unavailable — running job inline');
    await inline();
  }
}

export async function closeQueues() {
  await Promise.all([...queues.values()].map((q) => q.close()));
  queues.clear();
}
