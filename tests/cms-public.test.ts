import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { api, getApp, loginAs } from './helpers.js';
import { Enquiry } from '../src/modules/cms/cms.model.js';

describe('CMS and public API', () => {
  it('publishes a draft and serves it publicly with an ETag', async () => {
    const { token } = await loginAs('super_admin');
    const current = await api(token).get('/erp/cms');
    expect(current.status).toBe(200);
    const home = { ...current.body.data.draft.home, heroTitle: 'Tested headline' };
    const saved = await api(token).put('/erp/cms/draft', { content: { home } });
    expect(saved.status).toBe(200);
    expect(saved.body.data.unpublished).toContain('home');

    const before = await request(getApp()).get('/api/v1/public/content');
    expect(before.body.data.content.home.heroTitle).not.toBe('Tested headline');

    const pub = await api(token).post('/erp/cms/publish', { note: 'test' });
    expect(pub.status).toBe(200);
    const after = await request(getApp()).get('/api/v1/public/content');
    expect(after.body.data.content.home.heroTitle).toBe('Tested headline');
    expect(after.headers.etag).toBeTruthy();
    const notModified = await request(getApp()).get('/api/v1/public/content').set('If-None-Match', after.headers.etag);
    expect(notModified.status).toBe(304);
    expect((await api(token).get('/erp/cms/versions')).body.data.length).toBeGreaterThan(0);
  });

  it('rejects script URLs in content', async () => {
    const { token } = await loginAs('super_admin');
    const bad = await api(token).put('/erp/cms/draft', { content: { site: { logo: 'javascript:alert(1)' } } });
    expect(bad.status).toBe(422);
  });

  it('stores enquiries, silently drops honeypot bots and rate limits', async () => {
    const body = { name: 'Asha Verma', email: 'asha@example.com', phone: '+91 98100 12345', projectType: 'Healthcare', message: 'Need a quote' };
    const r = await request(getApp()).post('/api/v1/public/enquiries').send(body);
    expect(r.status).toBe(201);
    expect(r.body.data.reference).toMatch(/^ENQ-/);
    const bot = await request(getApp()).post('/api/v1/public/enquiries').send({ ...body, email: 'bot@example.com', website: 'http://spam' });
    expect(bot.status).toBe(201);
    expect(await Enquiry.exists({ email: 'bot@example.com' })).toBeNull();
    let limited = false;
    for (let i = 0; i < 4; i++) {
      const x = await request(getApp()).post('/api/v1/public/enquiries').send({ ...body, email: `n${i}@example.com` });
      if (x.status === 429) limited = true;
    }
    expect(limited).toBe(true);
  });

  it('lists enquiries for website editors only', async () => {
    const { token } = await loginAs('super_admin');
    expect((await api(token).get('/erp/cms/enquiries')).status).toBe(200);
    const { token: emp } = await loginAs('employee');
    expect((await api(emp).get('/erp/cms/enquiries')).status).toBe(403);
  });
});
