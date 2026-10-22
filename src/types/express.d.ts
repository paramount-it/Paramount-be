import type { AuthUser } from '../modules/auth/auth.types.js';

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Parsed + validated query/params (Express 5 makes req.query read-only). */
      valid: { query: any; params: any };
    }
  }
}

export {};
