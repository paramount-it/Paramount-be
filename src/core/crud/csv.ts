/** CSV with formula-injection protection (cells starting with = + - @ are prefixed with '). */
export function toCsv(rows: Record<string, unknown>[], keys: string[], headers: Record<string, string> = {}): string {
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = keys.map((k) => cell(headers[k] ?? k)).join(',');
  return [head, ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\r\n');
}
