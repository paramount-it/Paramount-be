import type { Express, NextFunction, Request, Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { z } from 'zod';
import { OpenAPIRegistry, OpenApiGeneratorV3, extendZodWithOpenApi } from '@asteasolutions/zod-to-openapi';
import { ALL_REGISTERS } from '../modules/index.js';

extendZodWithOpenApi(z);

/** OpenAPI 3 document built from the same zod schemas that validate requests. */
export function buildOpenApi() {
  const registry = new OpenAPIRegistry();
  const bearer = registry.registerComponent('securitySchemes', 'bearer', { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' });
  const security = [{ [bearer.name]: [] }];
  const json = (schema: z.ZodTypeAny) => ({ content: { 'application/json': { schema } } });
  const error = { description: 'Error', ...json(z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional(), requestId: z.string().optional() }) })) };

  const idParam = z.object({ id: z.string().openapi({ example: 'PTW-0001' }) });
  const mobileHeader = z.object({ 'x-client': z.literal('mobile').optional().openapi({ description: 'Send "mobile" from the app: the refresh token is returned in / read from the JSON body instead of a cookie' }) });
  registry.registerPath({
    method: 'post', path: '/api/v1/auth/login', tags: ['Auth'],
    request: { headers: mobileHeader, body: json(z.object({ email: z.string().email(), password: z.string() })) },
    responses: { 200: { description: 'Access token (+ refreshToken in body for X-Client: mobile, else httpOnly cookie), or { otp: { challenge } } when an emailed code is required' }, 401: error, 429: error },
  });
  registry.registerPath({
    method: 'post', path: '/api/v1/auth/otp/verify', tags: ['Auth'],
    request: { headers: mobileHeader, body: json(z.object({ challenge: z.string(), code: z.string().regex(/^\d{6}$/) })) },
    responses: { 200: { description: 'Same session payload as login' }, 400: error, 401: error },
  });
  for (const p of ['refresh', 'logout']) {
    registry.registerPath({
      method: 'post', path: `/api/v1/auth/${p}`, tags: ['Auth'],
      request: { headers: mobileHeader, body: json(z.object({ refreshToken: z.string().optional().openapi({ description: 'Mobile only (with X-Client: mobile)' }) })) },
      responses: { 200: { description: 'OK (refresh rotates the token: store the new one)' }, 401: error },
    });
  }

  const geoBody = z.object({ lat: z.number(), lng: z.number(), accuracy: z.number().optional() });
  const locationError = z.enum(['denied', 'unavailable', 'timeout', 'unsupported']);
  const tag = ['Attendance & location (ERP + app)'];
  registry.registerPath({ method: 'get', path: '/api/v1/erp/me/punch/today', tags: tag, security, responses: { 200: { description: "Today's punch, shift times and default work mode" } } });
  registry.registerPath({
    method: 'post', path: '/api/v1/erp/me/punch/in', tags: tag, security,
    request: { body: json(z.object({ mode: z.enum(['Office', 'Site', 'Field Visit']), location: geoBody.optional(), locationError: locationError.optional().openapi({ description: 'Why no location (send instead of location)' }) })) },
    responses: { 200: { description: 'Punch (street address is filled in shortly after on the server)' }, 409: error },
  });
  registry.registerPath({
    method: 'post', path: '/api/v1/erp/me/punch/out', tags: tag, security,
    request: { body: json(z.object({ location: geoBody.optional(), locationError: locationError.optional() })) },
    responses: { 200: { description: 'Punch' }, 409: error },
  });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/me/location/config', tags: tag, security, responses: { 200: { description: '{ tracking, punchedIn, shouldTrack, intervalSec, maxBatch, maxAgeHours } — run the background tracker only while shouldTrack' } } });
  registry.registerPath({
    method: 'post', path: '/api/v1/erp/me/location', tags: tag, security,
    request: { body: json(z.object({ pings: z.array(geoBody.extend({ at: z.string().datetime().optional(), speed: z.number().optional().openapi({ description: 'm/s' }), battery: z.number().optional().openapi({ description: '0–100' }), source: z.enum(['app', 'web']).optional() })).min(1).max(50) })) },
    responses: { 200: { description: '{ accepted, rejected } — pings older than 24 h are rejected' }, 409: { description: 'Tracking is off: stop the background tracker' }, 429: error },
  });
  const dateQuery = z.object({ date: z.string().openapi({ example: '2026-11-01' }) });
  const rangeQuery = z.object({ from: z.string(), to: z.string() });
  const dayDescription = '{ punch (in/out time, location, street address), pings, path (road route), snapped, stops [{ lat, lng, from, to, minutes, address }], summary { distanceKm, stops, firstAt, lastAt } }';
  registry.registerPath({ method: 'get', path: '/api/v1/erp/me/location/day', tags: tag, security, request: { query: dateQuery }, responses: { 200: { description: dayDescription } } });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/me/location/dates', tags: tag, security, request: { query: rangeQuery }, responses: { 200: { description: '[{ date, pings, punched }]' } } });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/employees/{id}/location/day', tags: tag, security, request: { params: idParam, query: dateQuery }, responses: { 200: { description: `HR view of an employee: ${dayDescription}` }, 403: error } });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/employees/{id}/location/dates', tags: tag, security, request: { params: idParam, query: rangeQuery }, responses: { 200: { description: '[{ date, pings, punched }]' }, 403: error } });
  registry.registerPath({ method: 'put', path: '/api/v1/erp/employees/{id}/tracking', tags: tag, security, request: { params: idParam, body: json(z.object({ on: z.boolean() })) }, responses: { 200: { description: 'Turns background tracking on/off for the employee' }, 403: error } });
  registry.registerPath({ method: 'post', path: '/api/v1/erp/employees/{id}/account-deletion', tags: ['App account deletion'], security, request: { params: idParam }, responses: { 200: { description: 'HR schedules deletion for an emailed request; takes effect after 7 days' }, 400: error, 403: error } });
  registry.registerPath({ method: 'delete', path: '/api/v1/erp/employees/{id}/account-deletion', tags: ['App account deletion'], security, request: { params: idParam }, responses: { 200: { description: 'HR cancels a pending deletion' }, 403: error, 409: error } });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/maps/config', tags: tag, security, responses: { 200: { description: '{ browserKey, addresses, intervalSec }' } } });
  registry.registerPath({ method: 'get', path: '/api/v1/erp/maps/address', tags: tag, security, request: { query: z.object({ lat: z.number(), lng: z.number() }) }, responses: { 200: { description: '{ address } (cached Google reverse geocode)' }, 403: error } });
  registry.registerPath({ method: 'get', path: '/api/v1/auth/me', tags: ['Auth'], security, responses: { 200: { description: 'Profile + permissions' } } });
  registry.registerPath({
    method: 'get', path: '/api/v1/erp/me/account/deletion', tags: ['App account deletion'], security,
    request: { headers: mobileHeader },
    responses: { 200: { description: '{ pending, graceDays, requestedAt, deleteAt }' }, 403: error },
  });
  registry.registerPath({
    method: 'post', path: '/api/v1/erp/me/account/deletion', tags: ['App account deletion'], security,
    request: { headers: mobileHeader, body: json(z.object({ password: z.string() })) },
    responses: { 200: { description: 'Deletion scheduled. Login stays open for 7 days so the employee can cancel.' }, 400: error, 403: error },
  });
  registry.registerPath({
    method: 'post', path: '/api/v1/erp/me/account/deletion/cancel', tags: ['App account deletion'], security,
    request: { headers: mobileHeader },
    responses: { 200: { description: 'Pending deletion cancelled' }, 403: error },
  });
  registry.registerPath({ method: 'get', path: '/api/v1/public/content', tags: ['Public'], responses: { 200: { description: 'Published website content' } } });
  registry.registerPath({ method: 'post', path: '/api/v1/public/enquiries', tags: ['Public'], responses: { 201: { description: 'Enquiry received' }, 400: error, 429: error } });

  for (const reg of ALL_REGISTERS) {
    const base = `/api/v1/erp${reg.meta.path}`;
    const tag = reg.meta.title;
    const create = registry.register(`${reg.meta.module}_create`, reg.createSchema as z.ZodTypeAny);
    const update = registry.register(`${reg.meta.module}_update`, reg.updateSchema as z.ZodTypeAny);
    registry.registerPath({ method: 'get', path: base, tags: [tag], security, responses: { 200: { description: `List ${tag}` }, 403: error } });
    registry.registerPath({ method: 'post', path: base, tags: [tag], security, request: { body: json(create) }, responses: { 201: { description: 'Created' }, 400: error, 403: error } });
    registry.registerPath({ method: 'get', path: `${base}/{id}`, tags: [tag], security, request: { params: idParam }, responses: { 200: { description: 'Record' }, 404: error } });
    registry.registerPath({ method: 'patch', path: `${base}/{id}`, tags: [tag], security, request: { params: idParam, body: json(update) }, responses: { 200: { description: 'Updated' }, 400: error, 404: error } });
    registry.registerPath({ method: 'delete', path: `${base}/{id}`, tags: [tag], security, request: { params: idParam }, responses: { 204: { description: 'Deleted (soft)' }, 404: error } });
  }

  return new OpenApiGeneratorV3(registry.definitions).generateDocument({
    openapi: '3.0.3',
    info: { title: 'Paramount Construction API', version: '1.0.0', description: 'ERP (/api/v1/erp) and website (/api/v1/public) API.' },
    servers: [{ url: '/' }],
  });
}

export function mountDocs(app: Express) {
  let doc: ReturnType<typeof buildOpenApi> | undefined;
  app.get('/docs/openapi.json', (_req, res) => {
    doc ??= buildOpenApi();
    res.json(doc);
  });
  app.use('/docs', (_req: Request, res: Response, next: NextFunction) => {
    res.removeHeader('Content-Security-Policy');
    next();
  }, swaggerUi.serve, swaggerUi.setup(undefined, { swaggerOptions: { url: '/docs/openapi.json' } }));
}
