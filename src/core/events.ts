import { EventEmitter } from 'node:events';
import { logger } from '../config/logger.js';
import type { AuthUser } from '../modules/auth/auth.types.js';

export interface RecordEvent {
  module: string;
  title: string;
  record: Record<string, any>;
  before?: Record<string, any> | null;
  user?: AuthUser;
  /** Which subsystem caused the change (e.g. "approvals", "payroll") so listeners can avoid loops. */
  source?: string;
}

interface Events {
  'record.created': RecordEvent;
  'record.updated': RecordEvent;
  'record.deleted': RecordEvent;
}

const emitter = new EventEmitter();
emitter.setMaxListeners(50);

/** In-process domain events (approvals, notifications, cache invalidation subscribe to these). */
export const bus = {
  on<K extends keyof Events>(event: K, handler: (payload: Events[K]) => Promise<void> | void) {
    emitter.on(event, (payload: Events[K]) => {
      Promise.resolve()
        .then(() => handler(payload))
        .catch((err) => logger.error({ err, event }, 'Event handler failed'));
    });
  },
  emit<K extends keyof Events>(event: K, payload: Events[K]) {
    emitter.emit(event, payload);
  },
  /** Waits for queued async handlers — used by tests. */
  flush: () => new Promise<void>((r) => setImmediate(r)),
};
