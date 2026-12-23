import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { UploadApiOptions, UploadApiResponse } from 'cloudinary';
import { cloudinary, cloudinaryEnabled } from '../../config/cloudinary.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';

const ARCHIVE = /^paramount-.*\.archive\.gz$/;
const CLOUD_TYPE = 'authenticated' as const;
const CLOUD_RESOURCE = 'raw' as const;

export type BackupResult = { file: string; bytes: number; pruned: string[]; cloudinaryPublicId?: string };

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

function backupFolder() {
  return `${env.CLOUDINARY_FOLDER}/backups`;
}

async function uploadBackup(file: string, bytes: number): Promise<string> {
  const name = basename(file);
  const options: UploadApiOptions = {
    resource_type: CLOUD_RESOURCE,
    type: CLOUD_TYPE,
    folder: backupFolder(),
    public_id: name,
    overwrite: true,
    invalidate: true,
  };
  const uploaded = (bytes > 90 * 1024 * 1024
    ? await cloudinary.uploader.upload_large(file, { ...options, chunk_size: 20_000_000 })
    : await cloudinary.uploader.upload(file, options)) as UploadApiResponse;
  if (!uploaded?.public_id) throw new Error('Cloudinary backup upload returned no public id');
  return uploaded.public_id;
}

async function listCloudBackups() {
  const resources: { public_id: string; created_at: string }[] = [];
  let nextCursor: string | undefined;
  do {
    const page = await cloudinary.api.resources({
      type: CLOUD_TYPE,
      resource_type: CLOUD_RESOURCE,
      prefix: `${backupFolder()}/`,
      max_results: 100,
      next_cursor: nextCursor,
    });
    resources.push(...(page.resources ?? []));
    nextCursor = page.next_cursor;
  } while (nextCursor);
  return resources;
}

async function pruneCloudBackups(keepDays: number) {
  const cutoff = Date.now() - keepDays * 86_400_000;
  const pruned: string[] = [];
  for (const item of await listCloudBackups()) {
    const name = basename(item.public_id);
    if (!ARCHIVE.test(name) && !ARCHIVE.test(`${name}.gz`)) continue;
    if (new Date(item.created_at).getTime() >= cutoff) continue;
    await cloudinary.uploader.destroy(item.public_id, { resource_type: CLOUD_RESOURCE, type: CLOUD_TYPE, invalidate: true });
    pruned.push(item.public_id);
    logger.info({ publicId: item.public_id }, 'Pruned old Cloudinary MongoDB backup');
  }
  return pruned;
}

async function storeBackupOffsite(file: string, bytes: number, keepDays: number) {
  if (!cloudinaryEnabled) {
    logger.warn('Cloudinary is not configured — MongoDB backup kept on disk only');
    return undefined;
  }
  // Prune first, so old copies still expire when tonight's upload fails.
  try {
    await pruneCloudBackups(keepDays);
  } catch (err) {
    logger.warn({ err }, 'Cloudinary backup prune failed');
  }
  const publicId = await uploadBackup(file, bytes);
  logger.info({ publicId, mb: Number((bytes / 1024 / 1024).toFixed(2)) }, 'MongoDB backup uploaded to Cloudinary');
  return publicId;
}

/** gzip mongodump archive, copy it to Cloudinary when configured, then delete local archives older than BACKUP_KEEP_DAYS. */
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

  let cloudinaryPublicId: string | undefined;
  try {
    cloudinaryPublicId = await storeBackupOffsite(file, bytes, keepDays);
  } catch (err) {
    logger.error({ err, file }, 'MongoDB backup Cloudinary upload failed');
    throw new Error('MongoDB backup was written locally, but the Cloudinary upload failed');
  }
  return { file, bytes, pruned, cloudinaryPublicId };
}
