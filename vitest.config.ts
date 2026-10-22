import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    testTimeout: 30000,
    hookTimeout: 180000,
    pool: 'forks',
    poolOptions: { forks: { singleFork: true } },
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      MONGO_URI: 'mongodb://127.0.0.1:1/placeholder',
      REDIS_URL: 'redis://127.0.0.1:6379',
      JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123',
      JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef012',
      FIELD_ENCRYPTION_KEY: '1f'.repeat(32),
      CORS_ORIGINS: 'http://localhost:5173,http://localhost:3000',
      REVALIDATE_SECRET: 'test-revalidate',
      LOGIN_OTP_ROLES: '',
    },
  },
});
