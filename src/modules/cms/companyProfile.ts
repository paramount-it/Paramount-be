import { spawn } from 'node:child_process';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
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

type ProfilePaths = { dir: string; pdf: string; content: string };

/** Answer before Render's ~100s proxy cut-off; the ERP polls until the PDF is ready. */
const PROXY_WAIT_MS = 85_000;

let building: Promise<string> | null = null;
let ready: { file: string; dir: string } | null = null;

function firstExisting(candidates: string[]): string {
  return candidates.find((p) => p && existsSync(p)) ?? candidates[0] ?? '';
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

function freshWorkDir(): ProfilePaths {
  const dir = path.join(os.tmpdir(), `paramount-profile-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  return {
    dir,
    pdf: path.join(dir, PROFILE_PDF_NAME),
    content: path.join(dir, 'content.generated.json'),
  };
}

async function cleanup(dir: string): Promise<void> {
  if (ready?.dir === dir) ready = null;
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

function runBuild(paths: ProfilePaths): Promise<void> {
  const script = profileScript();
  if (!existsSync(script)) {
    throw ApiError.unavailable(
      'Company profile builder is not available on this server. Deploy profile/build-company-profile.mjs with the API image.',
    );
  }
  const pub = publicDir();
  if (!existsSync(pub)) {
    throw ApiError.unavailable(
      'Website public assets (logos / awards) were not found. Set WEBSITE_PUBLIC_DIR or include profile/public in the image.',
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
        PROFILE_BATCH_SIZE: process.env.PROFILE_BATCH_SIZE || (process.env.RENDER || process.env.RENDER_EXTERNAL_URL ? '3' : ''),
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
      if (code === 0 && existsSync(paths.pdf) && statSync(paths.pdf).size > 1000) resolve();
      else reject(new Error(cleanBuildError(stderr.trim() || `Profile builder exited with code ${code}`)));
    });
  });
}

/**
 * Always rebuild from the current published CMS. Temp files only — deleted after download.
 * Concurrent polls share the same in-progress build.
 */
export async function ensureLatestCompanyProfilePdf(): Promise<string> {
  if (ready && existsSync(ready.file)) return ready.file;
  if (building) return building;

  const paths = freshWorkDir();
  building = (async () => {
    const doc = await SiteContent.findById('main');
    if (!doc) throw ApiError.notFound('Website content is not available yet');
    await mkdir(paths.dir, { recursive: true });
    await writeFile(paths.content, JSON.stringify(doc.published ?? {}, null, 0), 'utf8');
    logger.info({ version: doc.version, dir: paths.dir }, 'Building latest company profile from published CMS');
    await runBuild(paths);
    ready = { file: paths.pdf, dir: paths.dir };
    return paths.pdf;
  })();

  void building.catch(async (err) => {
    logger.error({ err }, 'Company profile build failed');
    await cleanup(paths.dir);
  });
  building = building.finally(() => {
    building = null;
  });
  return building;
}

/** No stored profile. Download always builds from live published content. */
export function scheduleCompanyProfileRebuild(): void {}

function cleanBuildError(raw: string): string {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const hit = [...lines].reverse().find((l) => l.startsWith('Error: '));
  if (hit) return hit.slice('Error: '.length);
  if (raw.includes('Chrome timed out')) return 'The company profile took too long to build. Try again.';
  if (raw.includes('Chrome/Edge not found') || raw.includes('chrome exited')) {
    return 'Could not build the company profile PDF. Ensure Chromium is installed on the API server.';
  }
  return lines[0]?.slice(0, 220) || 'Could not build the company profile PDF.';
}

function sendPdfHeaders(res: Response, size?: number): void {
  res.setHeader('Content-Type', 'application/pdf');
  if (size != null) res.setHeader('Content-Length', String(size));
  res.setHeader('Content-Disposition', `attachment; filename="${PROFILE_PDF_NAME}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function waitMs<T>(promise: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/** Build the latest published profile and stream it. Returns 202 while still building (ERP polls). */
export async function streamCompanyProfile(res: Response): Promise<void> {
  let file: string | undefined;
  try {
    file = await waitMs(ensureLatestCompanyProfilePdf(), PROXY_WAIT_MS);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    logger.error({ err }, 'Company profile build failed');
    throw ApiError.unavailable(err instanceof Error ? cleanBuildError(err.message) : 'Could not build the company profile PDF.');
  }

  if (!file) {
    res.status(202).json({
      data: {
        status: 'building',
        message: 'Building the latest company profile from published website content. Retry shortly.',
      },
    });
    return;
  }

  const dir = path.dirname(file);
  const { size } = statSync(file);
  sendPdfHeaders(res, size);
  const stream = createReadStream(file);
  const done = () => void cleanup(dir);
  stream.on('close', done);
  stream.on('error', done);
  res.on('finish', done);
  res.on('close', done);
  stream.pipe(res);
}
