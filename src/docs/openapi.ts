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

  registry.registerPath({
    method: 'post', path: '/api/v1/auth/login', tags: ['Auth'],
    request: { body: json(z.object({ email: z.string().email(), password: z.string() })) },
    responses: { 200: { description: 'Access token; refresh token set as httpOnly cookie' }, 401: error, 429: error },
  });
  for (const p of ['refresh', 'logout']) registry.registerPath({ method: 'post', path: `/api/v1/auth/${p}`, tags: ['Auth'], responses: { 200: { description: 'OK' }, 401: error } });
  registry.registerPath({ method: 'get', path: '/api/v1/auth/me', tags: ['Auth'], security, responses: { 200: { description: 'Profile + permissions' } } });
  registry.registerPath({ method: 'get', path: '/api/v1/public/content', tags: ['Public'], responses: { 200: { description: 'Published website content' } } });
  registry.registerPath({ method: 'post', path: '/api/v1/public/enquiries', tags: ['Public'], responses: { 201: { description: 'Enquiry received' }, 400: error, 429: error } });

  const idParam = z.object({ id: z.string().openapi({ example: 'PTW-0001' }) });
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
    info: { title: 'Paramount Constructions API', version: '1.0.0', description: 'ERP (/api/v1/erp) and website (/api/v1/public) API.' },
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
