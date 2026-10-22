import { afterAll, beforeAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';
import { setRedis } from '../src/config/redis.js';

// Test files share one forked process (and the mongoose singleton) but re-evaluate our modules,
// so models compiled by the previous file must be dropped before this file defines them again.
mongoose.deleteModel(/.+/);

let replSet: MongoMemoryReplSet;

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  await mongoose.connect(replSet.getUri(), { dbName: `test_${process.pid}_${Date.now()}` });
  setRedis(new RedisMock() as unknown as Redis);
  await new RedisMock().flushall();
  const { seedRoles } = await import('../src/modules/rbac/rbac.service.js');
  await seedRoles();
});

afterAll(async () => {
  await mongoose.connection.dropDatabase().catch(() => undefined);
  await mongoose.disconnect();
  await replSet?.stop();
});
