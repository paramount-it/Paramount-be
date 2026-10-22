/** Pure salary maths, ported from erp/src/modules/payroll/payrollData.js. No I/O here. */
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const PAY_DAY = 12;
export const PROCESS_DAY = 7;
export const PF_WAGE_CAP = 15000;
export const ESIC_LIMIT = 21000;

export const monthLabel = (key: string) => `${MONTH_NAMES[Number(key.slice(5)) - 1]} ${key.slice(0, 4)}`;

type Regime = { std: number; rebateUpTo: number; slabs: Array<[number, number]> };
const REGIMES: Record<'New' | 'Old', Regime> = {
  New: { std: 75000, rebateUpTo: 1200000, slabs: [[400000, 0], [800000, 0.05], [1200000, 0.1], [1600000, 0.15], [2000000, 0.2], [2400000, 0.25], [Infinity, 0.3]] },
  Old: { std: 50000, rebateUpTo: 500000, slabs: [[250000, 0], [500000, 0.05], [1000000, 0.2], [Infinity, 0.3]] },
};

export function annualTax(income: number, regime: Opt<string> = 'New') {
  const r = REGIMES[regime as 'New' | 'Old'] ?? REGIMES.New;
  const taxable = income - r.std;
  if (taxable <= r.rebateUpTo) return 0;
  let tax = 0;
  let lower = 0;
  for (const [upper, rate] of r.slabs) {
    if (taxable > lower) tax += (Math.min(taxable, upper) - lower) * rate;
    lower = upper;
  }
  return tax * 1.04;
}

type Opt<T> = T | null | undefined;

export interface PayEmployee {
  ctc?: Opt<number>;
  basicPct?: Opt<number>;
  hraPct?: Opt<number>;
  otApplicable?: Opt<string>;
  otRate?: Opt<number>;
  pfApplicable?: Opt<string>;
  esicApplicable?: Opt<string>;
  taxRegime?: Opt<string>;
}

export interface Adjustments {
  bonus?: Opt<number>;
  advance?: Opt<number>;
}

export const otRateOf = (e: PayEmployee, gross = Number(e.ctc) || 0) => (e.otApplicable === 'No' ? 0 : Number(e.otRate) || Math.round(gross / 208));

export function structure(e: PayEmployee, gross: number, factor: number, otHours = 0, adj: Adjustments = {}) {
  const basicPct = (Number(e.basicPct) || 50) / 100;
  const hraPct = (Number(e.hraPct) || 20) / 100;
  const earnedGross = Math.round(gross * factor);
  const basic = Math.round(gross * basicPct * factor);
  const hra = Math.round(gross * hraPct * factor);
  const special = earnedGross - basic - hra;
  const otPay = Math.round(otHours * otRateOf(e, gross));
  const bonus = Number(adj.bonus) || 0;
  const totalEarnings = earnedGross + otPay + bonus;
  const pf = e.pfApplicable === 'No' ? 0 : Math.round(Math.min(basic, PF_WAGE_CAP) * 0.12);
  const esic = gross <= ESIC_LIMIT && e.esicApplicable !== 'No' ? Math.ceil(totalEarnings * 0.0075) : 0;
  const tds = factor > 0 ? Math.round(annualTax(gross * 12, e.taxRegime) / 12) : 0;
  const advance = Number(adj.advance) || 0;
  const deductions = pf + esic + tds + advance;
  return { monthlyGross: gross, basic, hra, special, earnedGross, otPay, bonus, totalEarnings, pf, esic, tds, advance, deductions, net: totalEarnings - deductions };
}

export function salaryBreakup(e: PayEmployee) {
  const gross = Number(e.ctc) || 0;
  const s = structure(e, gross, 1);
  const employerPf = e.pfApplicable === 'No' ? 0 : Math.round(Math.min(s.basic, PF_WAGE_CAP) * 0.12);
  return { ...s, employerPf, annualCtc: (gross + employerPf) * 12, otRate: otRateOf(e, gross) };
}

export interface AttendanceDay {
  status: string;
  ot?: number;
}

/** Paid days = eligible days (from joining, up to today) minus loss of pay (Absent = 1, Half Day = 0.5). */
export function attendanceSummary(month: string, joining: Opt<string>, today: string, days: AttendanceDay[]) {
  const [y, m] = month.split('-').map(Number);
  const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const start = `${month}-01`;
  const end = `${month}-${String(monthDays).padStart(2, '0')}`;
  const from = joining && joining > start ? joining : start;
  const to = end > today ? today : end;
  const eligibleDays = to < from ? 0 : Number(to.slice(8)) - Number(from.slice(8)) + 1;
  const count = (s: string) => days.filter((r) => r.status === s).length;
  const lop = count('Absent') + 0.5 * count('Half Day');
  return {
    monthDays, eligibleDays, lop, paidDays: Math.max(0, eligibleDays - lop),
    otHours: days.reduce((s, r) => s + (Number(r.ot) || 0), 0),
    present: count('Present'), leave: count('CL') + count('SL'), halfDays: count('Half Day'),
  };
}

export function payDateOf(month: string) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, PAY_DAY));
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function processDateOf(month: string) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, PROCESS_DAY));
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
