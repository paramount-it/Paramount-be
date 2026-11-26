import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Response } from 'express';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { ApiError } from '../../core/http/ApiError.js';
import { SiteContent } from './cms.model.js';

export const PROFILE_PDF_NAME = 'Paramount_Corporate_Profile.pdf';

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const assetDir = path.join(backendRoot, 'assets', 'company-profile');
const pdfPath = path.join(assetDir, PROFILE_PDF_NAME);
const metaPath = path.join(assetDir, 'meta.json');
const contentPath = path.join(assetDir, 'content.generated.json');

type Meta = { version: number; publishedAt?: string; builtAt: string };

let inFlight: Promise<string> | null = null;

function profileScript(): string {
  if (env.COMPANY_PROFILE_SCRIPT) return path.resolve(backendRoot, env.COMPANY_PROFILE_SCRIPT);
  return path.resolve(backendRoot, '../website/scripts/build-company-profile.mjs');
}

function publicDir(): string {
  if (env.WEBSITE_PUBLIC_DIR) return path.resolve(backendRoot, env.WEBSITE_PUBLIC_DIR);
  return path.resolve(backendRoot, '../website/public');
}

function readMeta(): Meta | null {
  try {
    return JSON.parse(readFileSync(metaPath, 'utf8')) as Meta;
  } catch {
    return null;
  }
}

function isFresh(version: number): boolean {
  if (!existsSync(pdfPath)) return false;
  const meta = readMeta();
  return Boolean(meta && meta.version === version && statSync(pdfPath).isFile());
}

function runBuild(): Promise<void> {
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
        PROFILE_CONTENT_FILE: contentPath,
        PROFILE_OUT_DIR: assetDir,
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
      if (code === 0 && existsSync(pdfPath)) resolve();
      else reject(new Error(stderr.trim() || `Profile builder exited with code ${code}`));
    });
  });
}

/** Rebuild PDF from published CMS when version changed (shared lock for concurrent downloads). */
export async function ensureLatestCompanyProfilePdf(): Promise<string> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const doc = await SiteContent.findById('main');
    if (!doc) throw ApiError.notFound('Website content is not available yet');
    const version = doc.version;
    const publishedAt = doc.publishedAt?.toISOString();
    if (isFresh(version)) return pdfPath;

    await mkdir(assetDir, { recursive: true });
    await writeFile(contentPath, JSON.stringify(doc.published ?? {}, null, 0), 'utf8');
    logger.info({ version }, 'Building company profile PDF from published CMS');
    await runBuild();
    const meta: Meta = { version, publishedAt, builtAt: new Date().toISOString() };
    writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    return pdfPath;
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Kick off a background rebuild after publish (download stays fast if it finishes first). */
export function scheduleCompanyProfileRebuild(): void {
  void ensureLatestCompanyProfilePdf().catch((err) => {
    logger.warn({ err }, 'Background company profile rebuild failed');
  });
}

/** Ensure PDF matches published CMS version, then stream as attachment. */
export async function streamCompanyProfile(res: Response): Promise<void> {
  let file: string;
  try {
    file = await ensureLatestCompanyProfilePdf();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    logger.error({ err }, 'Company profile build failed');
    throw ApiError.unavailable(
      err instanceof Error ? err.message : 'Could not build the company profile PDF. Ensure Chrome/Edge is installed on the API server.',
    );
  }

  const { size, mtime } = statSync(file);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Length', String(size));
  res.setHeader('Last-Modified', mtime.toUTCString());
  res.setHeader('Content-Disposition', `attachment; filename="${PROFILE_PDF_NAME}"`);
  res.setHeader('Cache-Control', 'no-store');
  createReadStream(file).pipe(res);
}
