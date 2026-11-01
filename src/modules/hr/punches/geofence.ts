import { metersBetween } from '../location/geoMath.js';

export const PUNCH_RULES = ['Anywhere', 'Fixed location'] as const;
export const GEO_STATUSES = ['In range', 'Out of range', 'No location', 'Mock location', 'Not configured'] as const;
export const REVIEW_STATUSES = ['Pending', 'Approved', 'Rejected'] as const;
export const DEFAULT_RADIUS_M = 150;
/** Most of the reported GPS accuracy is forgiven, so honest punches with a weak fix aren't flagged. */
const MAX_LEEWAY_M = 100;

export type GeoStatus = (typeof GEO_STATUSES)[number];
export type GeoCheck = { status: GeoStatus; site?: string; distanceM?: number; radiusM?: number };
type Fix = { lat: number; lng: number; accuracy?: number; mocked?: boolean };
type Rule = { punchRule?: string | null; punchLocation?: { lat?: number | null; lng?: number | null; label?: string | null } | null; punchRadius?: number | null };

/** Statuses that need HR to approve the punch. */
export const isFlagged = (c?: GeoCheck | null) => Boolean(c && ['Out of range', 'No location', 'Mock location'].includes(c.status));

/** "28.6270, 77.3730" or a Google Maps link (…/@28.627,77.373,17z or ?q=28.627,77.373) -> { lat, lng }. */
export function parseCoordinates(text: string): { lat: number; lng: number } | null {
  const m = /(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/.exec(text);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0) ? { lat, lng } : null;
}

/** Checks a punch position against the employee's punch-in location. Null when the employee may punch anywhere. */
export function checkGeofence(emp: Rule, fix?: Fix | null): GeoCheck | null {
  if (emp.punchRule !== 'Fixed location') return null;
  const at = emp.punchLocation;
  if (at?.lat == null || at?.lng == null) return { status: 'Not configured' };
  const radiusM = emp.punchRadius || DEFAULT_RADIUS_M;
  const site = at.label || 'assigned location';
  if (!fix) return { status: 'No location', site, radiusM };
  const distanceM = Math.round(metersBetween(fix, { lat: at.lat, lng: at.lng }));
  if (fix.mocked) return { status: 'Mock location', site, distanceM, radiusM };
  const leeway = Math.min(fix.accuracy ?? 0, MAX_LEEWAY_M);
  return { status: distanceM - leeway <= radiusM ? 'In range' : 'Out of range', site, distanceM, radiusM };
}
