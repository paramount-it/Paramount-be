import { Router } from 'express';
import { z } from 'zod';
import { env } from '../../../config/env.js';
import { authorize } from '../../../core/middleware/auth.js';
import { rateLimit } from '../../../core/middleware/rateLimit.js';
import { validate } from '../../../core/middleware/validate.js';
import { ok } from '../../../core/http/respond.js';
import { parseCoordinates } from '../punches/geofence.js';
import { mapsEnabled, reverseGeocode, searchPlaces } from './maps.service.js';

export const mapsRouter = Router();

/** Browser map key for the ERP (the mobile app uses its own Android/iOS-restricted keys). */
mapsRouter.get('/config', (_req, res) => {
  ok(res, { browserKey: env.GOOGLE_MAPS_BROWSER_KEY || null, addresses: mapsEnabled(), intervalSec: env.LOCATION_INTERVAL_SEC });
});

/** Place search for picking an employee's punch-in location on the map ("lat, lng" is returned as-is). */
mapsRouter.get(
  '/search',
  authorize('employees', 'edit'),
  rateLimit({ name: 'geosearch', windowSec: 60, max: 30, key: (r) => r.user!.id }),
  validate({ query: z.object({ q: z.string().trim().min(3).max(200) }) }),
  async (req, res) => {
    const p = parseCoordinates(req.valid.query.q);
    if (p) return ok(res, [{ label: (await reverseGeocode(p)) ?? `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`, ...p }]);
    ok(res, await searchPlaces(req.valid.query.q));
  },
);

/** Street address for any point on a trail (cached; the day endpoint already includes punch and stop addresses). */
mapsRouter.get(
  '/address',
  authorize('employees', 'view'),
  rateLimit({ name: 'geocode', windowSec: 60, max: 60, key: (r) => r.user!.id }),
  validate({ query: z.object({ lat: z.coerce.number().min(-90).max(90), lng: z.coerce.number().min(-180).max(180) }) }),
  async (req, res) => {
    ok(res, { address: await reverseGeocode(req.valid.query) });
  },
);
