import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

const ARCHIVE = /^paramount-.*\.archive\.gz$/;

export type BackupResult = { file: string; bytes: number; pruned: string[] };

function dump(uri: string, file: string): Promise<number> {
  return new Promise((done) => {
    const child = spawn('mongodump', ['--uri', uri, '--gzip', `--archive=${file}`], { stdio: 'inherit' });
    child.on('error', (err: NodeJS.ErrnoException) => {
      logger.error(err.code === 'ENOENT' ? 'mongodump not found — install the MongoDB Database Tools.' : err.message);
      done(1);
    });
    child.on('exit', (code) => done(code ?? 1));
  });
}

/** gzip mongodump archive, then delete archives older than BACKUP_KEEP_DAYS. */
export async function runMongoBackup(): Promise<BackupResult> {
  const dir = resolve(env.BACKUP_DIR || 'backups');
  const keepDays = env.BACKUP_KEEP_DAYS;
  mkdirSync(dir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(dir, `paramount-${stamp}.archive.gz`);
  const code = await dump(env.MONGO_URI, file);
  if (code !== 0) {
    try { unlinkSync(file); } catch { /* partial file may not exist */ }
    throw new Error(`MongoDB backup failed (exit ${code})`);
  }

  const bytes = statSync(file).size;
  logger.info({ file, mb: Number((bytes / 1024 / 1024).toFixed(2)) }, 'MongoDB backup written');

  const cutoff = Date.now() - keepDays * 86_400_000;
  const pruned: string[] = [];
  for (const name of readdirSync(dir)) {
    if (!ARCHIVE.test(name)) continue;
    const path = join(dir, name);
    if (statSync(path).mtimeMs < cutoff) {
      unlinkSync(path);
      pruned.push(name);
      logger.info({ name }, 'Pruned old MongoDB backup');
    }
  }
  return { file, bytes, pruned };
}
