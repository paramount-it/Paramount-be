import dns from 'node:dns';
import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from './logger.js';

mongoose.set('strictQuery', true);

const PUBLIC_DNS = ['1.1.1.1', '8.8.8.8'];
/** mongodb+srv needs an SRV lookup; a local DNS proxy (VPN, filter) that refuses it would otherwise stop the API from starting. */
const srvLookupRefused = (err: unknown) =>
  (err as { syscall?: string; code?: string })?.syscall === 'querySrv' && ['ECONNREFUSED', 'ETIMEOUT', 'ESERVFAIL'].includes(String((err as { code?: string }).code));

export async function connectDb(uri = env.MONGO_URI): Promise<typeof mongoose> {
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));
  const opts = { autoIndex: !env.isProd, maxPoolSize: 20, serverSelectionTimeoutMS: 10000 };
  try {
    await mongoose.connect(uri, opts);
  } catch (err) {
    if (!uri.startsWith('mongodb+srv://') || !srvLookupRefused(err)) throw err;
    logger.warn({ dnsServers: dns.getServers() }, `MongoDB SRV lookup refused - retrying with public DNS (${PUBLIC_DNS.join(', ')})`);
    dns.setServers(PUBLIC_DNS);
    await mongoose.connect(uri, opts);
  }
  logger.info('MongoDB connected');
  return mongoose;
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}

/** Runs `fn` inside a transaction. Requires a replica set (see docker-compose.yml). */
export async function withTransaction<T>(fn: (session: mongoose.ClientSession) => Promise<T>): Promise<T> {
  const session = await mongoose.startSession();
  try {
    let result!: T;
    await session.withTransaction(async () => {
      result = await fn(session);
    });
    return result;
  } finally {
    await session.endSession();
  }
}
