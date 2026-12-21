# Paramount Construction — Backend API

Node 20 + TypeScript + Express 5, MongoDB (Mongoose), Redis (cache, sessions, rate limits, BullMQ) and Cloudinary (files).
Serves the ERP (`/api/v1/erp/*`, authenticated) and the public website (`/api/v1/public/*`, cached).

## Quick start (local)

```bash
cp .env.example .env              # then set the secrets (see "Secrets" below)
docker compose up -d mongo redis  # single-node replica set (transactions) + Redis
npm install
npm run seed                      # roles, ERP snapshot data, CMS, admin user (prints a password if none set)
npm run dev                       # API on :4000  ·  API docs on /docs (non-production only)
npm run worker:dev                # background jobs (or set QUEUE_ENABLED=false to run them inline)
```

Point the frontends at it:

| App | File | Setting |
| --- | --- | --- |
| ERP (Vite) | `erp/.env` | `VITE_API_URL=http://localhost:4000` (unset = mock-data demo mode) |
| Website (Next) | `website/.env.local` | `CMS_API_URL`, `NEXT_PUBLIC_API_URL`, `REVALIDATE_SECRET` |

Demo logins: set `SEED_DEMO_PASSWORD` before seeding to create every ERP demo user (never in production).

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run dev` / `npm run worker:dev` | API / worker with reload |
| `npm test` | Integration tests (in-memory Mongo replica set + Redis mock) |
| `npm run typecheck` · `npm run lint` | Static checks |
| `npm run build` · `npm start` · `npm run worker` | Production build and processes |
| `npm run seed` · `npm run seed:prod` | Idempotent seed (dev via tsx / prod from `dist`) |
| `npm run extract:erp` | Regenerate register field definitions, RBAC defaults and the seed snapshot from `../erp/src` |
| `npm run backup` | `mongodump` archive into `./backups`, plus a private Cloudinary copy when configured (prunes after `BACKUP_KEEP_DAYS`, default 14) |
| `npm run load:public` | Load test of the public read API (`API_URL`, `CONCURRENCY`, `DURATION`, `P95_BUDGET_MS`) |

## Layout

```
src/
  config/        env (zod-validated, fails fast), logger, db, redis
  core/          crud register engine, http helpers, middleware (auth, rbac, validate, sanitize, rate limit,
                 idempotency, errors), security (argon2, AES-256-GCM field crypto), cache, queue, events
  modules/       one folder per domain: auth, users, rbac, hr/*, accounts/*, projects/*, safety/*, cms, ...
                 every ERP register has its own model + router (`*.register.ts`)
  docs/          OpenAPI generated from the zod schemas
  seed/          idempotent seed + erp-snapshot.json
  server.ts      HTTP process (graceful shutdown)   worker.ts   BullMQ workers + schedules
tests/           vitest + supertest integration suites
```

## Deployment

Topology: `api` (stateless, scale horizontally) + `worker` (1+ replicas) + MongoDB replica set + Redis, behind a TLS
load balancer. `docker compose up -d --build` runs the whole stack on one host.

1. **Data stores** — MongoDB 7 **replica set** (payroll payment, leave and settlement use transactions; Atlas works).
   Redis 7 with `maxmemory-policy noeviction` (BullMQ requirement) and AOF persistence.
2. **Secrets** — generate unique values per environment:
   - `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`: `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
   - `FIELD_ENCRYPTION_KEY` (Aadhaar / PAN / bank): `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
     **Back this key up separately from the database — encrypted fields are unrecoverable without it.**
   - `REVALIDATE_SECRET`: same value in the backend and the website.
3. **Environment** — `NODE_ENV=production`, `COOKIE_SECURE=true`, `TRUST_PROXY=<number of proxies>`,
   `CORS_ORIGINS=https://erp.example.com,https://www.example.com`, Cloudinary credentials,
   `WEBSITE_REVALIDATE_URL=https://www.example.com/api/revalidate`.
   The refresh cookie is `SameSite=Strict`, so the ERP and API must share a registrable domain
   (e.g. `erp.example.com` + `api.example.com`).
4. **Build & run** — `docker build -t paramount-api .`; run `node dist/server.js` and `node dist/worker.js` from the
   same image. Health: `GET /health` (liveness), `GET /ready` (Mongo + Redis).
5. **First boot** — `docker compose run --rm api npm run seed:prod` with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`
   set (or read the generated password from the output). Change it on first login.
6. **Frontends** — build the ERP with `VITE_API_URL=https://api.example.com`; deploy the website with
   `CMS_API_URL`, `NEXT_PUBLIC_API_URL` and `REVALIDATE_SECRET`. Publishing in the CMS calls the website's
   `/api/revalidate`, which expires the `public-content` tag.
7. **Backups** — the worker runs `mongodump` every midnight IST into `BACKUP_DIR` and, when Cloudinary is
   configured, uploads the same archive as a private file under `CLOUDINARY_FOLDER/backups`. Both copies are
   pruned after `BACKUP_KEEP_DAYS` (default 14). Manual run: `npm run backup` / `npm run backup:prod`.
   Restore: `mongorestore --uri "$MONGO_URI" --gzip --archive=<file> --drop`.
   Test a restore at least quarterly. Redis holds only sessions, cache and queues — no backup required.
8. **Scheduled jobs** (worker) — MongoDB dump at midnight IST, monthly payroll processing on the 7th 06:00 IST,
   audit-log retention (730 days) daily 02:30, report exports and notifications on demand.

### Release checklist

- [ ] `npm run typecheck && npm run lint && npm test` green
- [ ] Secrets rotated from `.env.example` defaults; `FIELD_ENCRYPTION_KEY` escrowed
- [ ] `COOKIE_SECURE=true`, HTTPS only, HSTS at the load balancer
- [ ] `CORS_ORIGINS` lists only the production ERP and website origins
- [ ] `SEED_DEMO_PASSWORD` empty; seeded admin password changed
- [ ] Backup job running and a restore tested
- [ ] `npm run load:public` against staging within budget

## Security — OWASP ASVS 4.0 Level 1 checklist

| Area | Control | Where |
| --- | --- | --- |
| V2 Authentication | argon2id (19 MiB, t=2) password hashing; dummy verify on unknown emails (no user enumeration) | `core/security/password.ts`, `auth.service.ts` |
| | Password policy (10–128 chars, 3 of 4 character classes, common-password list, must not contain the username); temp passwords force change on first login | `core/security/password.ts` |
| | Lockout after 5 failures for 15 min + per-IP and per-account login rate limits | `auth.service.ts`, `auth.routes.ts` |
| | Password change bumps `tokenVersion` → every existing session/access token is revoked | `auth.service.ts` (tested) |
| V3 Sessions | 15-min JWT access token in memory (never localStorage); refresh token in `httpOnly`, `Secure`, `SameSite=Strict` cookie | `auth.routes.ts` |
| | Refresh rotation with reuse detection — replaying an old token revokes the whole family | `auth.service.ts` (tested) |
| | Cookie endpoints reject foreign `Origin` (CSRF); logout deletes server-side session | `auth.routes.ts` (tested) |
| V4 Access control | Deny-by-default RBAC per module/action from the DB matrix; checked server-side on every route | `core/middleware/auth.ts` |
| | Row scoping: owner registers (own expenses/TA-DA/tasks), site-scoped roles, own payslip only | `core/crud/register.ts`, `payroll.routes.ts` (tested) |
| | Approval-only statuses and settled/paid records are immutable to non-system callers | `register.ts`, `claims.ts` (tested) |
| V5 Validation & encoding | zod schemas on every body/query/param; unknown keys stripped; 422 with field errors | `core/middleware/validate.ts` |
| | NoSQL operator injection and prototype pollution blocked (`$`/`.`/`__proto__` keys, `$`/brackets in query) | `core/middleware/sanitize.ts` (tested) |
| | CMS rejects `javascript:`/`data:` URLs and markup; CSV exports escape formula prefixes | `cms.service.ts`, `register.ts` (tested) |
| V6 Cryptography | AES-256-GCM field encryption for Aadhaar, PAN, bank account; HMAC blind index for uniqueness; masked on read | `core/security/fieldCrypto.ts` |
| V7 Errors & logging | Structured errors without stack traces in production; request IDs; pino with secret redaction | `errorHandler.ts`, `config/logger.ts` |
| | Audit log of logins, lockouts, permission/role changes, payroll, deletes (730-day retention) | `modules/audit` |
| V8 Data protection | `Cache-Control: no-store` on auth and one-time passwords; PII masked unless the caller can edit | `auth.routes.ts`, `users.routes.ts` |
| V9 Communications | HTTPS terminated at the load balancer; `COOKIE_SECURE=true`; HSTS via helmet | `app.ts` |
| V11 Business logic | Rate limits (public 300/min/IP, ERP 600/min/user, enquiries 3/min + 10/h, punches, uploads) | `core/middleware/rateLimit.ts` |
| | `Idempotency-Key` on payroll payment prevents double pay; transactions for multi-document writes | `idempotency.ts`, `payroll.service.ts` (tested) |
| V12 Files | Size limit, MIME allow-list verified by magic bytes, private files as Cloudinary `authenticated` with 10-min signed URLs | `modules/uploads` |
| V13 API | CORS allow-list with credentials; JSON body limits (1 MB, 2 MB for CMS) → 413; `X-Powered-By` removed | `app.ts` (tested) |
| V14 Config | Env validated at boot (fails fast); helmet CSP `default-src 'none'`; non-root Docker user | `config/env.ts`, `Dockerfile` |

Known gaps / follow-ups: MFA for Super Admin and HR (ASVS L2), dependency scanning in CI, dashboard aggregates are
not yet site-scoped, and the ERP still uses bundled data for screens not yet backed by a dedicated endpoint
(DPR, labour attendance, location map, notifications UI).
