import type { RequestHandler } from 'express';
import type { ZodTypeAny } from 'zod';
import { ApiError } from '../http/ApiError.js';

interface Schemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

const issuesOf = (err: { issues: { path: (string | number)[]; message: string }[] }) =>
  err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));

/** Validates and replaces body; parsed query/params land on req.valid (Express 5 query is read-only). */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    if (schemas.params) {
      const r = schemas.params.safeParse(req.params);
      if (!r.success) return next(ApiError.validation(issuesOf(r.error), 'Invalid URL parameters'));
      req.valid.params = r.data;
    }
    if (schemas.query) {
      const r = schemas.query.safeParse(req.query);
      if (!r.success) return next(ApiError.validation(issuesOf(r.error), 'Invalid query parameters'));
      req.valid.query = r.data;
    }
    if (schemas.body) {
      const r = schemas.body.safeParse(req.body ?? {});
      if (!r.success) return next(ApiError.validation(issuesOf(r.error)));
      req.body = r.data;
    }
    next();
  };
}
