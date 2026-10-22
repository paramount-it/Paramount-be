import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../../core/middleware/validate.js';
import { rateLimit } from '../../core/middleware/rateLimit.js';
import { ApiError } from '../../core/http/ApiError.js';
import { created, ok } from '../../core/http/respond.js';
import { zText } from '../../core/http/zod.js';
import { CMS_SECTIONS } from './cms.model.js';
import { publicContent, submitEnquiry } from './cms.service.js';

/** Read-only website API (no auth). Responses are CDN-cacheable; publishing purges the Redis copy. */
export const publicRouter = Router();

const CACHE = 'public, max-age=60, s-maxage=300, stale-while-revalidate=600';

publicRouter.get('/content', async (req, res) => {
  const data = await publicContent();
  const etag = `W/"v${data.version}"`;
  res.setHeader('Cache-Control', CACHE);
  res.setHeader('ETag', etag);
  if (req.get('If-None-Match') === etag) return void res.status(304).end();
  ok(res, data);
});

publicRouter.get('/content/:section', validate({ params: z.object({ section: z.enum(Object.keys(CMS_SECTIONS) as [string, ...string[]]) }) }), async (req, res) => {
  const data = await publicContent();
  const section = data.content[req.valid.params.section];
  const etag = `W/"v${data.version}-${createHash('sha1').update(req.valid.params.section).digest('hex').slice(0, 8)}"`;
  res.setHeader('Cache-Control', CACHE);
  res.setHeader('ETag', etag);
  if (req.get('If-None-Match') === etag) return void res.status(304).end();
  ok(res, section ?? null);
});

publicRouter.get('/projects/:slug', validate({ params: z.object({ slug: z.string().regex(/^[a-z0-9-]{1,120}$/) }) }), async (req, res) => {
  const data = await publicContent();
  const items = ((data.content.projects as { items?: Array<{ slug?: string }> })?.items ?? []);
  const project = items.find((p) => p.slug === req.valid.params.slug);
  if (!project) throw ApiError.notFound('Project not found');
  res.setHeader('Cache-Control', CACHE);
  ok(res, project);
});

const phone = z.string().trim().regex(/^[+\d][\d\s-]{6,18}$/, 'Enter a valid phone number');

publicRouter.post(
  '/enquiries',
  rateLimit({ name: 'enquiry-min', windowSec: 60, max: 3 }),
  rateLimit({ name: 'enquiry-hour', windowSec: 3600, max: 10 }),
  validate({
    body: z.object({
      name: zText(120).min(2, 'Please enter your name'),
      company: zText(160).optional(),
      email: z.string().trim().toLowerCase().email('Enter a valid email').max(200),
      phone,
      projectType: zText(80).optional(),
      location: zText(160).optional(),
      requirement: zText(300).optional(),
      message: zText(3000).optional(),
      /** Honeypot: hidden on the form, bots fill it in. */
      website: z.string().max(0).optional().or(z.string().transform(() => '__bot__')),
    }),
  }),
  async (req, res) => {
    const { website, ...input } = req.body;
    if (website === '__bot__') return void created(res, { received: true });
    created(res, await submitEnquiry(input, { ip: req.ip, userAgent: req.get('user-agent') }));
  },
);
