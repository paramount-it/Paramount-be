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

  it('turns each enquiry into a marketing lead the marketing team can see', async () => {
    const r = await request(getApp()).post('/api/v1/public/enquiries')
      .send({ name: 'Ravi Kumar', email: 'ravi@example.com', phone: '+91 98100 55555', projectType: 'Corporate Office', location: 'Noida', message: 'Office fit-out, 8,000 sq ft' });
    expect(r.status).toBe(201);
    const enquiry = await Enquiry.findOne({ code: r.body.data.reference }).lean();
    expect(enquiry?.leadCode).toMatch(/^LD-/);

    const { token: mkt } = await loginAs('marketing');
    const lead = await api(mkt).get(`/erp/marketing/leads/${enquiry!.leadCode}`);
    expect(lead.status).toBe(200);
    expect(lead.body.data).toMatchObject({
      source: 'Website', status: 'New', company: 'Ravi Kumar', contact: 'Ravi Kumar', phone: '+91 98100 55555',
      interest: 'Commercial Interiors', location: 'Noida', enquiryCode: r.body.data.reference, email: 'ravi@example.com',
    });
    expect(lead.body.data.notes).toContain('Office fit-out, 8,000 sq ft');
    await api(mkt).patch(`/erp/marketing/leads/${enquiry!.leadCode}`, { enquiryCode: 'ENQ-HACK' });
    expect((await api(mkt).get(`/erp/marketing/leads/${enquiry!.leadCode}`)).body.data.enquiryCode).toBe(r.body.data.reference);

    await api(mkt).patch(`/erp/marketing/leads/${enquiry!.leadCode}`, { status: 'Site Visit', owner: 'Neha' });
    const { token } = await loginAs('super_admin');
    const list = await api(token).get('/erp/cms/enquiries?limit=50');
    const row = list.body.data.find((e: { id: string }) => e.id === r.body.data.reference);
    expect(row).toMatchObject({ leadCode: enquiry!.leadCode, leadStatus: 'Site Visit', leadOwner: 'Neha' });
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
