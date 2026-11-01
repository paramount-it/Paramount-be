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

async function getJson(url: string): Promise<any> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** Street address for a position (Google Geocoding), cached for a year. Null when unavailable. */
export async function reverseGeocode(p: LatLng): Promise<string | null> {
  if (!mapsEnabled() || !Number.isFinite(p?.lat) || !Number.isFinite(p?.lng)) return null;
  const key = keyOf(p);
  const hit = await GeoAddress.findById(key).lean();
  if (hit) return hit.address ?? null;
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${key}&language=en&key=${encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY)}`;
    const body = await getJson(url);
    if (body.status !== 'OK' && body.status !== 'ZERO_RESULTS') {
      logger.warn({ status: body.status }, 'Google geocoding failed');
      return null;
    }
    const address: string | null = body.results?.[0]?.formatted_address ?? null;
    await GeoAddress.updateOne({ _id: key }, { $set: { address, at: new Date() } }, { upsert: true });
    return address;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Google geocoding unavailable');
    return null;
  }
}

/** Address / place search for the punch-location picker (Google Geocoding, India-biased). */
export async function searchPlaces(query: string): Promise<Array<{ label: string; lat: number; lng: number }>> {
  if (!mapsEnabled()) return [];
  try {
    const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&region=in&components=country:IN&language=en&key=${encodeURIComponent(env.GOOGLE_MAPS_SERVER_KEY)}`;
    const body = await getJson(url);
    if (body.status !== 'OK') return [];
    return (body.results ?? []).slice(0, 5).map((r: any) => ({ label: r.formatted_address, lat: r.geometry.location.lat, lng: r.geometry.location.lng }));
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'Google place search unavailable');
    return [];
  }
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
