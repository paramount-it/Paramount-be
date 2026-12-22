import express, { type Express } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import { pinoHttp } from 'pino-http';
import mongoose from 'mongoose';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { getRedis } from './config/redis.js';
import { requestId } from './core/middleware/requestId.js';
import { sanitizeRequest } from './core/middleware/sanitize.js';
import { authenticate } from './core/middleware/auth.js';
import { errorHandler, notFound } from './core/middleware/errorHandler.js';
import { rateLimit } from './core/middleware/rateLimit.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { buildErpRouter, registerListeners } from './modules/index.js';
import { publicRouter } from './modules/cms/public.routes.js';
import { mountDocs } from './docs/openapi.js';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY);
  // Flat query strings only: nested objects can't reach Mongo filters and repeated keys fail zod (HPP).
  app.set('query parser', 'simple');

  app.use(requestId);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).id,
      autoLogging: { ignore: (req) => req.url === '/health' },
      customProps: (req) => ({ userId: (req as express.Request).user?.id }),
    }),
  );
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-site' },
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    }),
  );
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || env.CORS_ORIGINS.includes(origin)),
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id', 'X-Client', 'Idempotency-Key'],
      exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'Retry-After', 'Content-Disposition'],
      maxAge: 600,
    }),
  );
  app.use(compression());
  app.use('/api/v1/erp/cms', express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false, limit: '100kb' }));
  app.use(cookieParser());
  app.use(sanitizeRequest);

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });
  app.get('/ready', async (_req, res) => {
    const mongoOk = mongoose.connection.readyState === 1;
    const redisOk = await getRedis().ping().then(() => true).catch(() => false);
    res.status(mongoOk && redisOk ? 200 : 503).json({ mongo: mongoOk, redis: redisOk });
  });

  if (!env.isProd) mountDocs(app);

  registerListeners();
  app.use('/api/v1/auth', authRouter);
  app.use('/api/v1/public', rateLimit({ name: 'public', windowSec: 60, max: 300 }), publicRouter);
  app.use('/api/v1/erp', authenticate, rateLimit({ name: 'erp', windowSec: 60, max: 600, key: (req) => req.user?.id ?? req.ip ?? '' }), buildErpRouter());

  app.use(notFound);
  app.use(errorHandler);
  return app;
}
