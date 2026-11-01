import mongoose from 'mongoose';
import { ApiError } from '../../../core/http/ApiError.js';
import type { Ctx } from '../../../core/crud/register.js';
import { SUPER_ADMIN } from '../../rbac/rbac.service.js';
import { Employee } from '../employees/employee.model.js';
import { nowIst } from '../time.js';

export const PING_TTL_DAYS = 180;

const pingSchema = new mongoose.Schema(
  {
    employeeId: { type: String, required: true },
    date: { type: String, required: true },
    at: { type: Date, required: true },
    lat: { type: Number, required: true, min: -90, max: 90 },
    lng: { type: Number, required: true, min: -180, max: 180 },
    accuracy: Number,
    speed: Number,
    battery: Number,
    source: { type: String, enum: ['app', 'web'] },
  },
  { versionKey: false },
);
pingSchema.index({ employeeId: 1, date: 1, at: 1 });
pingSchema.index({ at: 1 }, { expireAfterSeconds: PING_TTL_DAYS * 86400 });

export const LocationPing = mongoose.model('LocationPing', pingSchema, 'location_pings');

export interface PingInput {
  lat: number;
  lng: number;
  accuracy?: number;
  speed?: number;
  battery?: number;
  source?: 'app' | 'web';
  at?: string;
}

/** Device pings from the signed-in employee; ignored server-side unless HR has tracking switched on. */
export async function recordPings(pings: PingInput[], ctx: Ctx) {
  if (ctx.user?.role === SUPER_ADMIN || !ctx.user?.employeeId) throw ApiError.forbidden();
  const emp = await Employee.findOne({ code: ctx.user.employeeId, deletedAt: null }, { locationTracking: 1 }).lean();
  if (!emp?.locationTracking) throw ApiError.conflict('Location tracking is off for your profile');
  const now = Date.now();
  const docs = pings
    .map((p) => ({ ...p, atDate: p.at ? new Date(p.at) : new Date() }))
    .filter((p) => !Number.isNaN(p.atDate.getTime()) && p.atDate.getTime() <= now + 60_000 && p.atDate.getTime() > now - 24 * 3600_000)
    .map((p) => ({
      employeeId: ctx.user!.employeeId!, date: nowIst(p.atDate).date, at: p.atDate, lat: p.lat, lng: p.lng,
      accuracy: p.accuracy, speed: p.speed, battery: p.battery, source: p.source,
    }));
  if (docs.length) await LocationPing.insertMany(docs, { ordered: false });
  return { accepted: docs.length, rejected: pings.length - docs.length };
}

export async function pingsOn(employeeId: string, date: string) {
  return LocationPing.find({ employeeId, date }, { _id: 0, lat: 1, lng: 1, accuracy: 1, speed: 1, battery: 1, source: 1, at: 1 }).sort({ at: 1 }).limit(2000).lean();
}

export async function datesWithPings(employeeId: string, from: string, to: string) {
  const rows = await LocationPing.aggregate<{ _id: string; count: number }>([
    { $match: { employeeId, date: { $gte: from, $lte: to } } },
    { $group: { _id: '$date', count: { $sum: 1 } } },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({ date: r._id, pings: r.count }));
}
