import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import multer from 'multer';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../http/ApiError.js';

export const notFound: RequestHandler = (req, _res, next) => next(ApiError.notFound(`Route ${req.method} ${req.path} not found`));

function normalize(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return ApiError.validation(err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  if (err instanceof mongoose.Error.ValidationError) {
    return ApiError.validation(Object.values(err.errors).map((e) => ({ path: e.path, message: e.message })));
  }
  if (err instanceof mongoose.Error.CastError) return ApiError.badRequest(`Invalid value for ${err.path}`);
  if (err instanceof multer.MulterError) {
    return err.code === 'LIMIT_FILE_SIZE' ? new ApiError(413, 'FILE_TOO_LARGE', `File exceeds ${env.UPLOAD_MAX_MB} MB`) : ApiError.badRequest(err.message);
  }
  const e = err as { code?: number; keyValue?: Record<string, unknown>; type?: string; status?: number };
  if (e?.code === 11000) return ApiError.conflict('A record with the same unique value already exists', e.keyValue && Object.keys(e.keyValue));
  if (e?.type === 'entity.too.large') return new ApiError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  if (e?.type === 'entity.parse.failed') return ApiError.badRequest('Malformed JSON body');
  return new ApiError(500, 'INTERNAL_ERROR', 'Something went wrong');
}

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const apiErr = normalize(err);
  if (apiErr.status >= 500) logger.error({ err, reqId: req.id, path: req.path }, 'Unhandled error');
  else logger.debug({ code: apiErr.code, reqId: req.id, path: req.path }, apiErr.message);
  res.status(apiErr.status).json({
    error: {
      code: apiErr.code,
      message: apiErr.message,
      ...(apiErr.details !== undefined ? { details: apiErr.details } : {}),
      requestId: req.id,
      ...(!env.isProd && apiErr.status >= 500 && err instanceof Error ? { stack: err.stack } : {}),
    },
  });
};
