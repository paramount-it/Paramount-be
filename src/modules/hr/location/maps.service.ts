import mongoose from 'mongoose';
import { env } from '../../../config/env.js';
import { logger } from '../../../config/logger.js';

export type LatLng = { lat: number; lng: number };

const TIMEOUT_MS = 6000;
/** Positions are rounded to ~11 m before lookup so nearby fixes share one cached (paid) address. */
const keyOf = (p: LatLng) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`;

const addressSchema = new mongoose.Schema(
  { _id: String, address: String, at: { type: Date, default: Date.now } },
  { versionKey: false },
);
addressSchema.index({ at: 1 }, { expireAfterSeconds: 365 * 86400 });
const GeoAddress = mongoose.model('GeoAddress', addressSchema, 'geo_addresses');

export const mapsEnabled = () => Boolean(env.GOOGLE_MAPS_SERVER_KEY);

const OSM_HEADERS = { 'User-Agent': 'ParamountERP/1.0 (punch-location-search)', Accept: 'application/json' };

async function getJson(url: string, headers?: Record<string, string>): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal, headers });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function googleFailed(status: string | undefined) {
  return Boolean(status && status !== 'OK' && status !== 'ZERO_RESULTS');
}

/** Drop office prefixes and expand U.P. so a free geocoder can still find the locality. */
function looseQuery(query: string) {
  return query
    .replace(/\b(regd\.?|registered)\s*(office|off\.?)\b[:,]*/gi, ' ')
    .replace(/\bU\.?\s*P\.?\b/gi, 'Uttar Pradesh')
    .replace(/\s+/g, ' ')
    .trim();
}

function searchAttempts(query: string) {
  return [...new Set([query.trim(), looseQuery(query)].filter((q) => q.length >= 3))];
}

async function osmSearch(query: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
  const attempts = searchAttempts(query);
  for (const q of attempts) {
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&countrycodes=in&q=${encodeURIComponent(q)}`;
      const rows = await getJson(url, OSM_HEADERS);
      const hits = (Array.isArray(rows) ? rows : [])
        .map((r: any) => ({ label: String(r.display_name || q), lat: Number(r.lat), lng: Number(r.lon) }))
        .filter((r: { lat: number; lng: number }) => Number.isFinite(r.lat) && Number.isFinite(r.lng));
      if (hits.length) return hits;
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'OpenStreetMap place search unavailable');
    }
  }
  return [];
}

async function osmReverse(p: LatLng): Promise<string | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${p.lat}&lon=${p.lng}`;
    const body = await getJson(url, OSM_HEADERS);
    return typeof body?.display_name === 'string' ? body.display_name : null;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'OpenStreetMap reverse geocoding unavailable');
    return null;
  }
}

/** Street address for a position (Google Geocoding, then OpenStreetMap), cached for a year. Null when unavailable. */
export async function reverseGeocode(p: LatLng): Promise<string | null> {
  if (!Number.isFinite(p?.lat) || !Number.isFinite(p?.lng)) return null;
  const key = keyOf(p);
  const hit = await GeoAddress.findById(key).lean();
  if (hit) return hit.address ?? null;
  let address: string | null = null;
  if (mapsEnabled()) {
    try {
      const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${key}&language=en&key=${encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY)}`;
      const body = await getJson(url);
      if (googleFailed(body.status)) logger.warn({ status: body.status, error: body.error_message }, 'Google geocoding failed');
      else address = body.results?.[0]?.formatted_address ?? null;
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'Google geocoding unavailable');
    }
  }
  if (!address) address = await osmReverse(p);
  if (address) await GeoAddress.updateOne({ _id: key }, { $set: { address, at: new Date() } }, { upsert: true });
  return address;
}

async function googleSearch(query: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
  if (!mapsEnabled()) return [];
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&region=in&components=country:IN&language=en&key=${encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY)}`;
    const body = await getJson(url);
    if (body.status !== 'OK') {
      if (googleFailed(body.status)) logger.warn({ status: body.status, error: body.error_message }, 'Google place search failed');
      return [];
    }
    return (body.results ?? []).slice(0, 5).map((r: any) => ({ label: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng }));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Google place search unavailable');
    return [];
  }
}

/** Address / place search for the punch-location picker (Google Geocoding, then OpenStreetMap). */
export async function searchPlaces(query: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
  const google = await googleSearch(query);
  if (google.length) return google;
  return osmSearch(query);
}

const ROADS_CHUNK = 100;

/** Road-following path through the GPS points (Google Roads snapToRoads). Null when unavailable. */
export async function snapToRoads(points: LatLng[]): Promise<LatLng[] | null> {
  if (!mapsEnabled() || points.length < 2) return null;
  const out: LatLng[] = [];
  try {
    // Chunks overlap by one point so the joined path stays continuous.
    for (let start = 0; start < points.length - 1; start += ROADS_CHUNK - 1) {
      const chunk = points.slice(start, start + ROADS_CHUNK);
      const path = chunk.map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`).join('|');
      const body = await getJson(`https://roads.googleapis.com/v1/snapToRoads?interpolate=true&path=${encodeURIComponent(path)}&key=${encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY)}`);
      if (body.error) throw new Error(body.error.status || body.error.message);
      for (const s of body.snappedPoints ?? []) out.push({ lat: s.location.latitude, lng: s.location.longitude });
    }
    return out.length >= 2 ? out : null;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Google road snapping unavailable');
    return null;
  }
}
