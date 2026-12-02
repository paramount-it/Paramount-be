import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { access, constants, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Response } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../../core/http/ApiError.js';
import { SiteContent } from './cms.model.js';

export const PROFILE_PDF_NAME = 'Paramount_Corporate_Profile.pdf';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

type Meta = { version: number; publishedAt?: string; builtAt: string };
type ProfilePaths = { dir: string; pdf: string; meta: string; content: string };

let inFlight: Promise<string> | null = null;
let pathsPromise: Promise<ProfilePaths> | null = null;

/** App directories are read-only for the container user (Docker `/app`, Vercel). Generated files go to a writable dir. */
async function profilePaths(): Promise<ProfilePaths> {
  if (!pathsPromise) {
    pathsPromise = resolveProfilePaths().catch((err) => {
      pathsPromise = null;
      throw err;
    });
  }
  return pathsPromise;
}

async function resolveProfilePaths(): Promise<ProfilePaths> {
  const bundled = path.join(backendRoot, 'assets', 'company-profile');
  let dir = bundled;
  if (!(await writable(bundled))) {
    dir = path.join(os.tmpdir(), 'paramount-company-profile');
    await mkdir(dir, { recursive: true });
    logger.info({ dir }, 'Company profile will be written to the temp directory');
  }
  return {
    dir,
    pdf: path.join(dir, PROFILE_PDF_NAME),
    meta: path.join(dir, 'meta.json'),
    content: path.join(dir, 'content.generated.json'),
  };
}

async function writable(dir: string): Promise<boolean> {
  try {
    await mkdir(dir, { recursive: true });
    await access(dir, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function firstExisting(candidates: string[]): string {
  return candidates.find((p) => existsSync(p)) ?? candidates[0] ?? '';
}

function profileScript(): string {
  if (env.COMPANY_PROFILE_SCRIPT) return path.resolve(backendRoot, env.COMPANY_PROFILE_SCRIPT);
  return firstExisting([
    path.resolve(backendRoot, '../website/scripts/build-company-profile.mjs'),
    path.resolve(backendRoot, 'profile/build-company-profile.mjs'),
  ]);
}

function publicDir(): string {
  if (env.WEBSITE_PUBLIC_DIR) return path.resolve(backendRoot, env.WEBSITE_PUBLIC_DIR);
  return firstExisting([
    path.resolve(backendRoot, '../website/public'),
    path.resolve(backendRoot, 'profile/public'),
  ]);
}

function readMeta(metaPath: string): Meta | null {
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8')) as Meta;
  } catch {
    return null;
  }
}

function isFresh(version: number, paths: ProfilePaths): boolean {
  if (!existsSync(paths.pdf)) return false;
  const meta = readMeta(paths.meta);
  return Boolean(meta && meta.version === version && statSync(paths.pdf).isFile());
}

function runBuild(paths: ProfilePaths): Promise<void> {
  const script = profileScript();
  if (!existsSync(script)) {
    throw ApiError.unavailable(
      'Company profile builder is not available on this server. Set COMPANY_PROFILE_SCRIPT / deploy the website scripts folder.',
    );
  }
  const pub = publicDir();
  if (!existsSync(pub)) {
    throw ApiError.unavailable(
      'Website public assets (logos / awards) were not found. Set WEBSITE_PUBLIC_DIR to the website public folder.',
    );
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: {
        ...process.env,
        PROFILE_CONTENT_FILE: paths.content,
        PROFILE_OUT_DIR: paths.dir,
        PROFILE_PUBLIC_DIR: pub,
        PROFILE_SKIP_ERP_COPY: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stdout?.on('data', (buf: Buffer) => logger.info({ builder: buf.toString().trim() }, 'company-profile'));
    child.stderr?.on('data', (buf: Buffer) => {
      const t = buf.toString();
      stderr += t;
      logger.warn({ builder: t.trim() }, 'company-profile');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && existsSync(paths.pdf)) resolve();
      else reject(new Error(stderr.trim() || `Profile builder exited with code ${code}`));
    });
  });
}

/** Rebuild PDF from published CMS when version changed (shared lock for concurrent downloads). */
export async function ensureLatestCompanyProfilePdf(): Promise<string> {
  if (inFlight) return inFlight;
  const job = (async () => {
    const doc = await SiteContent.findById('main');
    if (!doc) throw ApiError.notFound('Website content is not available yet');
    const paths = await profilePaths();
    const version = doc.version;
    const publishedAt = doc.publishedAt?.toISOString();
    if (isFresh(version, paths)) return paths.pdf;

    await mkdir(paths.dir, { recursive: true });
    await writeFile(paths.content, JSON.stringify(doc.published ?? {}, null, 0), 'utf8');
    logger.info({ version }, 'Building company profile PDF from published CMS');
    await runBuild(paths);
    const meta: Meta = { version, publishedAt, builtAt: new Date().toISOString() };
    writeFileSync(paths.meta, JSON.stringify(meta, null, 2));
    return paths.pdf;
  })().finally(() => {
    inFlight = null;
  });
  // A download may stop waiting before the build finishes. Keep the rejection handled either way.
  void job.catch((err) => logger.error({ err }, 'Company profile build failed'));
  inFlight = job;
  return inFlight;
}

/** Kick off a background rebuild after publish (download stays fast if it finishes first). */
export function scheduleCompanyProfileRebuild(): void {
  void ensureLatestCompanyProfilePdf().catch((err) => {
    logger.warn({ err }, 'Background company profile rebuild failed');
  });
}

/** Render's proxy closes a request that has not responded in about 100s. Answer before that and let the build finish. */
const PROXY_WAIT_MS = 70_000;

function waitForPdf(ms: number): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    ensureLatestCompanyProfilePdf().then(
      (file) => {
        clearTimeout(timer);
        resolve(file);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Ensure PDF matches published CMS version, then stream as attachment. */
export async function streamCompanyProfile(res: Response): Promise<void> {
  let file: string | undefined;
  try {
    file = await waitForPdf(PROXY_WAIT_MS);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    logger.error({ err }, 'Company profile build failed');
    throw ApiError.unavailable(
      err instanceof Error ? err.message : 'Could not build the company profile PDF. Ensure Chrome/Edge is installed on the API server.',
    );
  }
  if (!file) {
    res.setHeader('Retry-After', '45');
    throw ApiError.unavailable('The company profile is still being prepared. Wait about a minute and download it again.');
  }

  const { size, mtime } = statSync(file);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(size));
  res.setHeader('Last-Modified', mtime.toUTCString());
  res.setHeader('Content-Disposition', `attachment; filename="${PROFILE_PDF_NAME}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  createReadStream(file).pipe(res);
}
