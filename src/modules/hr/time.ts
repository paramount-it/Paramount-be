/** Calendar/time helpers shared by punches, attendance, leave and payroll. All dates are IST wall-clock. */
export const TZ = 'Asia/Kolkata';
export const GRACE_MINS = 15;
export const HALF_DAY_MINS = 4 * 60 + 30;
export const FULL_DAY_MINS = 9 * 60;

export function timeToMins(t?: string | null): number | null {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}

export const minsToTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

export function lateAfterShift(shiftIn?: string, grace = GRACE_MINS) {
  const base = timeToMins(shiftIn);
  return base === null ? null : minsToTime(base + grace);
}

export function isLateCheckIn(checkIn: string, shiftIn?: string, grace = GRACE_MINS) {
  const limit = timeToMins(shiftIn);
  const t = timeToMins(checkIn);
  return limit !== null && t !== null && t > limit + grace;
}

/** Current IST date (YYYY-MM-DD) and time (HH:MM). */
export function nowIst(d = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

export const monthOf = (date: string) => date.slice(0, 7);
export const daysInMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};
export const isSunday = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
  return out;
}

export function addMonths(month: string, n: number) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
