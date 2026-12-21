/**
 * MongoDB backup: gzip'd mongodump archive under ./backups (or BACKUP_DIR), pruning archives older than BACKUP_KEEP_DAYS.
 * When Cloudinary is configured, the archive is also uploaded as a private raw file under CLOUDINARY_FOLDER/backups.
 * Requires the MongoDB Database Tools (`mongodump`) on PATH.
 *
 *   npm run backup
 *   BACKUP_DIR=/mnt/backups BACKUP_KEEP_DAYS=30 npm run backup
 *
 * The worker also runs this dump every midnight IST.
 * Restore:  mongorestore --uri "$MONGO_URI" --gzip --archive=backups/paramount-<stamp>.archive.gz --drop
 */
import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { v2 as cloudinary } from 'cloudinary';

try {
  process.loadEnvFile?.('.env');
} catch {
  /* no .env — rely on the real environment */
}

const uri = process.env.MONGO_URI;
if (!uri) {
  console.error('MONGO_URI is not set');
  process.exit(1);
}

const dir = resolve(process.env.BACKUP_DIR || 'backups');
const keepDays = Number(process.env.BACKUP_KEEP_DAYS || 14);
const cloudFolder = `${process.env.CLOUDINARY_FOLDER || 'paramount'}/backups`;
const cloudinaryEnabled = Boolean(process.env.CLOUDINARY_CLOUD_NAME && process.env.CLOUDINARY_API_KEY && process.env.CLOUDINARY_API_SECRET);
mkdirSync(dir, { recursive: true });

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const file = join(dir, `paramount-${stamp}.archive.gz`);

const code = await new Promise((done) => {
  const child = spawn('mongodump', ['--uri', uri, '--gzip', `--archive=${file}`], { stdio: 'inherit' });
  child.on('error', (err) => {
    console.error(err.code === 'ENOENT' ? 'mongodump not found — install the MongoDB Database Tools.' : err.message);
    done(1);
  });
  child.on('exit', (c) => done(c ?? 1));
});

if (code !== 0) {
  try { unlinkSync(file); } catch { /* partial file may not exist */ }
  console.error(`Backup failed (exit ${code})`);
  process.exit(code);
}

const size = statSync(file).size;
console.log(`Backup written: ${file} (${(size / 1024 / 1024).toFixed(2)} MB)`);

if (cloudinaryEnabled) {
  cloudinary.config({
    cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
    api_key: process.env.CLOUDINARY_API_KEY,
    api_secret: process.env.CLOUDINARY_API_SECRET,
    secure: true,
  });
  try {
    const name = basename(file);
    const options = {
      resource_type: 'raw',
      type: 'authenticated',
      folder: cloudFolder,
      public_id: name,
      overwrite: true,
      invalidate: true,
    };
    const uploaded = size > 90 * 1024 * 1024
      ? await cloudinary.uploader.upload_large(file, { ...options, chunk_size: 20_000_000 })
      : await cloudinary.uploader.upload(file, options);
    console.log(`Uploaded to Cloudinary: ${uploaded.public_id}`);

    const cutoff = Date.now() - keepDays * 86_400_000;
    let nextCursor;
    do {
      const page = await cloudinary.api.resources({
        type: 'authenticated',
        resource_type: 'raw',
        prefix: `${cloudFolder}/`,
        max_results: 100,
        next_cursor: nextCursor,
      });
      for (const item of page.resources ?? []) {
        const itemName = basename(item.public_id);
        if (!/^paramount-.*\.archive(\.gz)?$/.test(itemName)) continue;
        if (new Date(item.created_at).getTime() >= cutoff) continue;
        await cloudinary.uploader.destroy(item.public_id, { resource_type: 'raw', type: 'authenticated', invalidate: true });
        console.log(`Pruned Cloudinary ${item.public_id}`);
      }
      nextCursor = page.next_cursor;
    } while (nextCursor);
  } catch (err) {
    console.error('Cloudinary upload failed. Local backup was kept.');
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
} else {
  console.warn('Cloudinary is not configured — local backup only');
}

const cutoff = Date.now() - keepDays * 86_400_000;
for (const name of readdirSync(dir)) {
  if (!/^paramount-.*\.archive\.gz$/.test(name)) continue;
  const path = join(dir, name);
  if (statSync(path).mtimeMs < cutoff) {
    unlinkSync(path);
    console.log(`Pruned ${name}`);
  }
}
