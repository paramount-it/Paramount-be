/**
 * MongoDB backup: gzip'd mongodump archive under ./backups (or BACKUP_DIR), pruning archives older than BACKUP_KEEP_DAYS.
 * Requires the MongoDB Database Tools (`mongodump`) on PATH.
 *
 *   npm run backup
 *   BACKUP_DIR=/mnt/backups BACKUP_KEEP_DAYS=30 npm run backup
 *
 * The worker also runs this dump every midnight IST.
 * Restore:  mongorestore --uri "$MONGO_URI" --gzip --archive=backups/paramount-<stamp>.archive.gz --drop
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';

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

const cutoff = Date.now() - keepDays * 86_400_000;
for (const name of readdirSync(dir)) {
  if (!/^paramount-.*\.archive\.gz$/.test(name)) continue;
  const path = join(dir, name);
  if (statSync(path).mtimeMs < cutoff) {
    unlinkSync(path);
    console.log(`Pruned ${name}`);
  }
}
