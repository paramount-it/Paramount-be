import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';

const KEY = Buffer.from(env.FIELD_ENCRYPTION_KEY, 'hex');
const PREFIX = 'enc:v1:';

/** AES-256-GCM for PII at rest (Aadhaar, PAN, bank account). Output: enc:v1:<iv>.<tag>.<cipher> (base64url). */
export function encryptField(plain: string | undefined | null): string | undefined {
  if (plain === undefined || plain === null || plain === '') return undefined;
  if (plain.startsWith(PREFIX)) return plain;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return `${PREFIX}${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptField(value: string | undefined | null): string | undefined {
  if (!value) return undefined;
  if (!value.startsWith(PREFIX)) return value;
  const [iv, tag, data] = value.slice(PREFIX.length).split('.');
  const decipher = createDecipheriv('aes-256-gcm', KEY, Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

/** Deterministic keyed hash so encrypted values can still be checked for duplicates. */
export const blindIndex = (plain: string) => createHmac('sha256', KEY).update(plain.trim().toUpperCase()).digest('hex');

export const maskTail = (value: string | undefined, keep = 4, pad = 'XXXX ') => (value ? `${pad}${value.slice(-keep)}` : '');
export const maskAadhaar = (v?: string) => (v ? `XXXX XXXX ${v.slice(-4)}` : '');
export const maskAccount = (v?: string) => (v ? `•••• ${v.slice(-4)}` : '');
export const maskPan = (v?: string) => (v ? `${v.slice(0, 2)}XXXXX${v.slice(-3)}` : '');
