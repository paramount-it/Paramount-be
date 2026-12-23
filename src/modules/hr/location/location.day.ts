import mongoose from 'mongoose';
import { env } from '../../../config/env.js';
import { escapeRegex } from '../../../core/http/zod.js';
import { Punch } from '../punches/punch.model.js';
import { resolvePunchAddresses } from '../punches/punch.service.js';
import { LocationPing, PING_TTL_DAYS, pingsOn } from './location.service.js';
import { mapsEnabled, reverseGeocode, snapToRoads } from './maps.service.js';
import { metersBetween, type LatLng } from './geoMath.js';

/** Fixes worse than this are too vague to draw or measure with. */
const MAX_ACCURACY_M = 150;
/** A stop is the employee staying within this radius for at least STOP_MIN_MINS. */
const STOP_RADIUS_M = 150;
const STOP_MIN_MINS = 10;
/** GPS jitter while standing still; hops shorter than this don't add distance. */
const JITTER_M = 40;
/** Hops implying more than this speed are GPS glitches. */
const MAX_KMH = 160;
const MAX_STOP_ADDRESSES = 25;

type Ping = { lat: number; lng: number; accuracy?: number; at: Date };
export type Stop = { lat: number; lng: number; from: string; to: string; minutes: number; pings: number; address: string | null };

const daySchema = new mongoose.Schema(
  {
    _id: String,
    signature: String,
    path: [{ _id: false, lat: Number, lng: Number }],
    snapped: Boolean,
    distanceKm: Number,
    stops: [{ _id: false, lat: Number, lng: Number, from: String, to: String, minutes: Number, pings: Number, address: String }],
    at: { type: Date, default: Date.now },
  },
  { versionKey: false },
);
daySchema.index({ at: 1 }, { expireAfterSeconds: PING_TTL_DAYS * 86400 });
const LocationDay = mongoose.model('LocationDay', daySchema, 'location_days');

/** Removes an employee's route tracking: raw pings and the day routes computed from them. */
export async function eraseLocationHistory(employeeId: string) {
  await Promise.all([
    LocationPing.deleteMany({ employeeId }),
    LocationDay.deleteMany({ _id: { $regex: `^${escapeRegex(employeeId)}\\|` } }),
  ]);
}

export function detectStops(pings: Ping[]): Omit<Stop, 'address'>[] {
  const stops: Omit<Stop, 'address'>[] = [];
  let i = 0;
  while (i < pings.length) {
    let lat = pings[i].lat;
    let lng = pings[i].lng;
    let n = 1;
    let j = i + 1;
    while (j < pings.length && metersBetween({ lat: lat / n, lng: lng / n }, pings[j]) <= STOP_RADIUS_M) {
      lat += pings[j].lat;
      lng += pings[j].lng;
      n++;
      j++;
    }
    const from = pings[i].at;
    const to = pings[j - 1].at;
    const minutes = (to.getTime() - from.getTime()) / 60000;
    if (minutes >= STOP_MIN_MINS) {
      stops.push({ lat: lat / n, lng: lng / n, from: from.toISOString(), to: to.toISOString(), minutes: Math.round(minutes), pings: n });
      i = j;
    } else i++;
  }
  return stops;
}

export function trailKm(pings: Ping[]) {
  let m = 0;
  for (let i = 1; i < pings.length; i++) {
    const hop = metersBetween(pings[i - 1], pings[i]);
    const hours = (pings[i].at.getTime() - pings[i - 1].at.getTime()) / 3600000;
    if (hop < JITTER_M || (hours > 0 && hop / 1000 / hours > MAX_KMH)) continue;
    m += hop;
  }
  return Math.round(m / 100) / 10;
}

const pathKm = (path: LatLng[]) => {
  let m = 0;
  for (let i = 1; i < path.length; i++) m += metersBetween(path[i - 1], path[i]);
  return Math.round(m / 100) / 10;
};

async function computeDay(pings: Ping[]) {
  const stops = detectStops(pings);
  const snappedPath = await snapToRoads(pings);
  const withAddresses: Stop[] = [];
  for (const [i, s] of stops.entries()) withAddresses.push({ ...s, address: i < MAX_STOP_ADDRESSES ? await reverseGeocode(s) : null });
  return {
    path: snappedPath ?? pings.map((p) => ({ lat: p.lat, lng: p.lng })),
    snapped: Boolean(snappedPath),
    distanceKm: snappedPath ? pathKm(snappedPath) : trailKm(pings),
    stops: withAddresses,
  };
}

/**
 * Everything the ERP and the mobile app need to show one employee's day:
 * punch in/out (with addresses), raw GPS pings, road route, stops with addresses and totals.
 */
export async function locationDay(emp: { code: string; locationTracking?: boolean }, date: string) {
  const [rawPings, punchDoc] = await Promise.all([pingsOn(emp.code, date), Punch.findOne({ employeeId: emp.code, date }).lean()]);
  const punch = punchDoc ? await resolvePunchAddresses(punchDoc) : null;
  const usable = (rawPings as Ping[]).filter((p) => p.accuracy == null || p.accuracy <= MAX_ACCURACY_M);

  const last = rawPings[rawPings.length - 1]?.at;
  const signature = `${rawPings.length}|${last ? new Date(last).getTime() : 0}|${mapsEnabled() ? 1 : 0}`;
  const id = `${emp.code}|${date}`;
  let day = await LocationDay.findById(id).lean<Awaited<ReturnType<typeof computeDay>> & { signature: string }>();
  if (!day || day.signature !== signature) {
    const fresh = await computeDay(usable);
    await LocationDay.updateOne({ _id: id }, { $set: { ...fresh, signature, at: new Date() } }, { upsert: true });
    day = { ...fresh, signature };
  }

  return {
    date,
    tracking: Boolean(emp.locationTracking),
    intervalSec: env.LOCATION_INTERVAL_SEC,
    addresses: mapsEnabled(),
    punch: punch && {
      in: punch.in, out: punch.out || null, inAt: punch.inAt, outAt: punch.outAt ?? null, mode: punch.mode, site: punch.site ?? null,
      inLoc: punch.inLoc ?? null, outLoc: punch.outLoc ?? null, inAddress: punch.inAddress ?? null, outAddress: punch.outAddress ?? null,
      inLocError: punch.inLocError ?? null, outLocError: punch.outLocError ?? null,
      inCheck: punch.inCheck ?? null, outCheck: punch.outCheck ?? null, review: punch.review ?? null, reviewNote: punch.reviewNote ?? null,
    },
    pings: rawPings,
    path: day.path,
    snapped: day.snapped,
    stops: day.stops,
    summary: {
      pings: rawPings.length,
      firstAt: rawPings[0]?.at ?? null,
      lastAt: last ?? null,
      distanceKm: day.distanceKm,
      stops: day.stops.length,
      stoppedMins: day.stops.reduce((t, s) => t + s.minutes, 0),
    },
  };
}

/** Dates in a range that have pings or a punch, for the day picker. */
export async function trackedDates(employeeId: string, from: string, to: string) {
  const [pings, punches] = await Promise.all([
    LocationPing.aggregate<{ _id: string; count: number }>([
      { $match: { employeeId, date: { $gte: from, $lte: to } } },
      { $group: { _id: '$date', count: { $sum: 1 } } },
    ]),
    Punch.find({ employeeId, date: { $gte: from, $lte: to } }, { _id: 0, date: 1 }).lean(),
  ]);
  const map = new Map<string, { date: string; pings: number; punched: boolean }>();
  for (const p of pings) map.set(p._id, { date: p._id, pings: p.count, punched: false });
  for (const p of punches) map.set(p.date, { ...(map.get(p.date) ?? { date: p.date, pings: 0 }), punched: true });
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date));
}
