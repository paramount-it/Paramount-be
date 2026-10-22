import argon2 from 'argon2';
import { randomInt } from 'node:crypto';

const OPTIONS = { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const hashPassword = (plain: string) => argon2.hash(plain, OPTIONS);

export async function verifyPassword(hash: string, plain: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, plain);
  } catch {
    return false;
  }
}

/** Used to equalise timing when the account does not exist. */
let dummyHash: Promise<string> | null = null;
export const dummyVerify = async (plain: string) => {
  dummyHash ??= hashPassword('dummy-password-for-timing');
  await verifyPassword(await dummyHash, plain);
  return false;
};

const COMMON = new Set(['password', 'password123', 'paramount', 'paramount123', 'qwerty123', '123456789', 'welcome123', 'admin123']);

/** Mirrors the ERP's password rules: 10+ chars, 3 of 4 character classes, not common, not containing the email name. */
export function passwordProblems(pw: string, email = ''): string[] {
  const problems: string[] = [];
  if (pw.length < 10) problems.push('Use at least 10 characters');
  if (pw.length > 128) problems.push('Use at most 128 characters');
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3) problems.push('Mix at least three of: lowercase, uppercase, numbers, symbols');
  if (COMMON.has(pw.toLowerCase())) problems.push('This password is too common');
  const local = email.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && pw.toLowerCase().includes(local)) problems.push('Password must not contain your username');
  return problems;
}

export function generatePassword(length = 14): string {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%^&*-_=+?'];
  const all = sets.join('');
  const chars = sets.map((s) => s[randomInt(s.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}
