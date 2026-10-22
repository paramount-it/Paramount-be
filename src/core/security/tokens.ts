import jwt from 'jsonwebtoken';
import { createHash, randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';

export interface AccessPayload {
  sub: string;
  role: string;
  tv: number;
}

const ISSUER = 'paramount-api';
const AUDIENCE = 'paramount-erp';

export function signAccessToken(p: AccessPayload): string {
  return jwt.sign({ role: p.role, tv: p.tv }, env.JWT_ACCESS_SECRET, {
    subject: p.sub,
    expiresIn: env.ACCESS_TOKEN_TTL as jwt.SignOptions['expiresIn'],
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithm: 'HS256',
  });
}

export function verifyAccessToken(token: string): AccessPayload | null {
  try {
    const d = jwt.verify(token, env.JWT_ACCESS_SECRET, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['HS256'] }) as jwt.JwtPayload;
    if (typeof d.sub !== 'string' || typeof d.tv !== 'number' || typeof d.role !== 'string') return null;
    return { sub: d.sub, role: d.role, tv: d.tv };
  } catch {
    return null;
  }
}

/** Opaque refresh token; only its SHA-256 is stored server side. */
export const newRefreshToken = () => randomBytes(48).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
export const newId = (bytes = 12) => randomBytes(bytes).toString('base64url');
