import type { RequestHandler } from 'express';
import { ApiError } from '../http/ApiError.js';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_DEPTH = 12;

/** Returns the first unsafe key path, or null. Blocks NoSQL operator injection and prototype pollution. */
export function findUnsafeKey(value: unknown, path = '', depth = 0): string | null {
  if (depth > MAX_DEPTH) return path || '(root)';
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findUnsafeKey(value[i], `${path}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) {
      if (key.startsWith('$') || key.includes('.') || FORBIDDEN_KEYS.has(key)) return path ? `${path}.${key}` : key;
      const hit = findUnsafeKey((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key, depth + 1);
      if (hit) return hit;
    }
  }
  return null;
}

export const sanitizeRequest: RequestHandler = (req, _res, next) => {
  for (const [where, value] of [['body', req.body], ['query', req.query], ['params', req.params]] as const) {
    const hit = findUnsafeKey(value);
    if (hit) return next(ApiError.badRequest(`Illegal key in ${where}: ${hit}`));
  }
  // The flat query parser keeps "a[$ne]" as a literal key; reject bracket/operator syntax outright.
  const badQueryKey = Object.keys(req.query ?? {}).find((k) => /[$[\]]/.test(k));
  if (badQueryKey) return next(ApiError.badRequest(`Illegal key in query: ${badQueryKey}`));
  next();
};
