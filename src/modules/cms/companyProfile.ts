import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { access, constants, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { UploadApiResponse } from 'cloudinary';
import type { Response } from 'express';
import { cloudinary, cloudinaryEnabled } from '../../config/cloudinary.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../../core/http/ApiError.js';
import { SiteContent } from './cms.model.js';

export const PROFILE_PDF_NAME = 'Paramount_Corporate_Profile.pdf';
/** Bump when the PDF image recipe or layout changes so a stored Cloudinary copy is rebuilt. */
const PROFILE_BUILD_REV = 2;

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

type Meta = { version: number; publishedAt?: string; builtAt: string; buildRev?: number };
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
  return Boolean(meta && meta.version === version && meta.buildRev === PROFILE_BUILD_REV && statSync(paths.pdf).isFile());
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
    const stored = storedPdfUrl(doc.profilePdf, version);
    if (stored) return stored;

    await mkdir(paths.dir, { recursive: true });
    await writeFile(paths.content, JSON.stringify(doc.published ?? {}, null, 0), 'utf8');
    logger.info({ version }, 'Building company profile PDF from published CMS');
    await runBuild(paths);
    const meta: Meta = { version, publishedAt, builtAt: new Date().toISOString(), buildRev: PROFILE_BUILD_REV };
    writeFileSync(paths.meta, JSON.stringify(meta, null, 2));
    await rememberPdf(version, paths.pdf);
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

function storedPdfUrl(
  profilePdf: { version?: number | null; url?: string | null; buildRev?: number | null } | null | undefined,
  version: number,
): string | null {
  if (
    profilePdf?.version === version &&
    profilePdf.buildRev === PROFILE_BUILD_REV &&
    profilePdf.url?.startsWith('https://')
  ) {
    return profilePdf.url;
  }
  return null;
}

/** Keep the finished PDF off the server disk so the next download does not rebuild it. */
async function rememberPdf(version: number, filePath: string): Promise<void> {
  if (!cloudinaryEnabled) return;
  try {
    const uploaded = await new Promise<UploadApiResponse>((resolve, reject) => {
      cloudinary.uploader.upload(
        filePath,
        {
          resource_type: 'raw',
          folder: `${env.CLOUDINARY_FOLDER}/company-profile`,
          public_id: 'Paramount_Corporate_Profile',
          overwrite: true,
          invalidate: true,
          format: 'pdf',
        },
        (err, result) => (err || !result ? reject(err ?? new Error('Upload failed')) : resolve(result)),
      );
    });
    await SiteContent.updateOne(
      { _id: 'main' },
      { $set: { profilePdf: { version, buildRev: PROFILE_BUILD_REV, url: uploaded.secure_url, publicId: uploaded.public_id } } },
    );
  } catch (err) {
    logger.warn({ err }, 'Company profile was built but could not be stored for next time');
  }
}

function sendPdfHeaders(res: Response, size?: number): void {
  res.setHeader('Content-Type', 'application/pdf');
  if (size != null) res.setHeader('Content-Length', String(size));
  res.setHeader('Content-Disposition', `attachment; filename="${PROFILE_PDF_NAME}"`);
  res.setHeader('Cache-Control', 'private, max-age=60');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function cleanBuildError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hit = [...lines].reverse().find((l) => l.startsWith('Error: '));
  if (hit) return hit.slice('Error: '.length);
  if (raw.includes('Chrome timed out')) return 'The company profile took too long to build. Try again in a minute.';
  if (raw.includes('Chrome/Edge not found') || raw.includes('chrome exited')) {
    return 'Could not build the company profile PDF. Ensure Chrome is installed on the API server.';
  }
  return lines[0]?.slice(0, 220) || 'Could not build the company profile PDF.';
}

/** Ensure PDF matches published CMS version, then stream as attachment. */
export async function streamCompanyProfile(res: Response): Promise<void> {
  let target: string;
  try {
    target = await ensureLatestCompanyProfilePdf();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    logger.error({ err }, 'Company profile build failed');
    throw ApiError.unavailable(cleanBuildError(err));
  }

  if (target.startsWith('https://')) {
    const upstream = await fetch(target);
    if (!upstream.ok || !upstream.body) throw ApiError.unavailable('The stored company profile could not be downloaded');
    const len = Number(upstream.headers.get('content-length'));
    sendPdfHeaders(res, Number.isFinite(len) && len > 0 ? len : undefined);
    Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream).pipe(res);
    return;
  }

  const { size } = statSync(target);
  sendPdfHeaders(res, size);
  createReadStream(target).pipe(res);
}
