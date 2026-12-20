import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1'));

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),

  MONGO_URI: z.string().regex(/^mongodb(\+srv)?:\/\//, 'MONGO_URI must be a mongodb:// URI'),
  REDIS_URL: z.string().regex(/^rediss?:\/\//, 'REDIS_URL must be a redis:// URI').optional().or(z.literal('')),
  /** Alternative to REDIS_URL for hosted Redis (e.g. Redis Cloud) that hands out host/port/credentials. */
  REDIS_HOST: z.string().optional().default(''),
  REDIS_PORT: z.coerce.number().int().positive().optional(),
  REDIS_USERNAME: z.string().optional().default(''),
  REDIS_PASSWORD: z.string().optional().default(''),
  REDIS_TLS: bool,
  QUEUE_ENABLED: bool,

  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  ACCESS_TOKEN_TTL: z.string().regex(/^\d+[smhd]$/).default('15m'),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(60).default(7),
  COOKIE_SECURE: bool,
  /** Roles that must enter an emailed code after their password (comma-separated role keys, `*` = everyone, empty or `none` = nobody). */
  LOGIN_OTP_ROLES: z
    .string()
    .default('*')
    .transform((s) => s.split(',').map((r) => r.trim()).filter((r) => r && r.toLowerCase() !== 'none')),

  SMTP_HOST: z.string().default('smtp.gmail.com'),
  SMTP_PORT: z.coerce.number().int().positive().default(465),
  SMTP_SECURE: bool,
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  MAIL_FROM: z.string().optional().default(''),
  /** Also return the sign-in code to the browser (development convenience; ignored in production). */
  OTP_SHOW_CODE: bool,
  FIELD_ENCRYPTION_KEY: z.string().regex(/^[0-9a-fA-F]{64}$/, 'FIELD_ENCRYPTION_KEY must be 32 bytes of hex'),

  CORS_ORIGINS: z
    .string()
    .default('http://localhost:5173,http://localhost:3000')
    .transform((s) => s.split(',').map((o) => o.trim()).filter(Boolean)),

  CLOUDINARY_CLOUD_NAME: z.string().optional().default(''),
  CLOUDINARY_API_KEY: z.string().optional().default(''),
  CLOUDINARY_API_SECRET: z.string().optional().default(''),
  CLOUDINARY_FOLDER: z.string().default('paramount'),
  UPLOAD_MAX_MB: z.coerce.number().positive().max(50).default(10),
  /** Website videos go browser → Cloudinary directly; 100 MB is Cloudinary's single-request limit. */
  VIDEO_MAX_MB: z.coerce.number().positive().max(100).default(100),

  /** Server-side Google key (Geocoding + Roads APIs). Empty = no street addresses / road snapping. */
  GOOGLE_MAPS_SERVER_KEY: z.string().optional().default(''),
  /** Browser key (Maps JavaScript API, HTTP-referrer restricted) handed to the ERP to draw Google Maps. */
  GOOGLE_MAPS_BROWSER_KEY: z.string().optional().default(''),
  /** Seconds between background location pings from the app / ERP while tracking is on. */
  LOCATION_INTERVAL_SEC: z.coerce.number().int().min(60).max(3600).default(300),

  WEBSITE_REVALIDATE_URL: z.string().url().optional().or(z.literal('')),
  REVALIDATE_SECRET: z.string().optional().default(''),
  /** Path to website/scripts/build-company-profile.mjs (relative to backend root or absolute). */
  COMPANY_PROFILE_SCRIPT: z.string().optional().default(''),
  /** Path to website/public (logos + award images used while building the profile PDF). */
  WEBSITE_PUBLIC_DIR: z.string().optional().default(''),

  SEED_ADMIN_EMAIL: z.string().email().optional().or(z.literal('')),
  SEED_ADMIN_PASSWORD: z.string().optional().default(''),
  SEED_DEMO_PASSWORD: z.string().optional().default(''),

  /** Directory for nightly mongodump archives (relative to the process cwd, or absolute). */
  BACKUP_DIR: z.string().optional().default('backups'),
  BACKUP_KEEP_DAYS: z.coerce.number().int().min(1).max(365).default(14),
  /** Worker dumps MongoDB at midnight IST. Set false to disable the schedule (manual `npm run backup` still works). */
  BACKUP_ENABLED: bool,
});

export type Env = Omit<z.infer<typeof schema>, 'REDIS_URL'> & {
  REDIS_URL: string;
  isProd: boolean;
  isTest: boolean;
  cookieSecure: boolean;
  queueEnabled: boolean;
  showOtpCode: boolean;
  backupEnabled: boolean;
};

function redisUrl(e: z.infer<typeof schema>): string {
  if (e.REDIS_URL) return e.REDIS_URL;
  if (!e.REDIS_HOST) return 'redis://localhost:6379';
  const user = encodeURIComponent(e.REDIS_USERNAME);
  const pass = encodeURIComponent(e.REDIS_PASSWORD);
  const auth = user || pass ? `${user}:${pass}@` : '';
  return `${e.REDIS_TLS ? 'rediss' : 'redis'}://${auth}${e.REDIS_HOST}:${e.REDIS_PORT ?? 6379}`;
}

function load(): Env {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const e = parsed.data;
  const isProd = e.NODE_ENV === 'production';
  if (isProd) {
    if (/change-me/.test(e.JWT_ACCESS_SECRET + e.JWT_REFRESH_SECRET)) throw new Error('JWT secrets must be changed in production');
    if (/^0+$/.test(e.FIELD_ENCRYPTION_KEY)) throw new Error('FIELD_ENCRYPTION_KEY must be changed in production');
    if (e.JWT_ACCESS_SECRET === e.JWT_REFRESH_SECRET) throw new Error('Access and refresh secrets must differ');
  }
  return {
    ...e,
    REDIS_URL: redisUrl(e),
    isProd,
    isTest: e.NODE_ENV === 'test',
    cookieSecure: e.COOKIE_SECURE ?? isProd,
    queueEnabled: e.QUEUE_ENABLED ?? e.NODE_ENV !== 'test',
    showOtpCode: !isProd && (e.OTP_SHOW_CODE ?? e.NODE_ENV === 'development'),
    backupEnabled: e.BACKUP_ENABLED ?? e.NODE_ENV !== 'test',
  };
}

export const env: Env = load();
