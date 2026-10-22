/**
 * Load test for the public website API (no dependencies). Hammers the cached read endpoints and reports
 * throughput, latency percentiles and status codes. Exits non-zero if the p95 or error budget is blown.
 *
 *   npm run load:public
 *   API_URL=https://api.example.com CONCURRENCY=50 DURATION=30 npm run load:public
 *
 * Note: the public limiter allows 300 req/min per IP, so expect 429s unless you raise it or test from many IPs.
 * Count 429s as "limited", not failures; they prove the limiter works.
 */
const base = (process.env.API_URL || 'http://localhost:4000').replace(/\/+$/, '');
const concurrency = Number(process.env.CONCURRENCY || 20);
const durationSec = Number(process.env.DURATION || 15);
const p95BudgetMs = Number(process.env.P95_BUDGET_MS || 250);
const errorBudget = Number(process.env.ERROR_BUDGET || 0.01);

const paths = ['/api/v1/public/content', '/api/v1/public/content/projects', '/api/v1/public/content/contact', '/health'];

const latencies = [];
const statuses = new Map();
let errors = 0;
let networkErrors = 0;
let limited = 0;
const until = Date.now() + durationSec * 1000;

async function worker(id) {
  let i = id;
  while (Date.now() < until) {
    const path = paths[i++ % paths.length];
    const started = performance.now();
    try {
      const res = await fetch(base + path);
      await res.arrayBuffer();
      latencies.push(performance.now() - started);
      statuses.set(res.status, (statuses.get(res.status) || 0) + 1);
      if (res.status === 429) limited++;
      else if (res.status >= 400) errors++;
    } catch {
      errors++;
      networkErrors++;
    }
  }
}

console.log(`Load: ${base} · ${concurrency} workers · ${durationSec}s`);
await Promise.all(Array.from({ length: concurrency }, (_, i) => worker(i)));

latencies.sort((a, b) => a - b);
const pct = (p) => (latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] : 0);
const total = latencies.length + networkErrors;
const errorRate = total ? errors / total : 1;

console.log(`Requests: ${total} (${(total / durationSec).toFixed(1)} req/s)`);
console.log(`Latency ms  p50 ${pct(50).toFixed(1)}  p95 ${pct(95).toFixed(1)}  p99 ${pct(99).toFixed(1)}  max ${pct(100).toFixed(1)}`);
console.log(`Statuses: ${[...statuses].map(([s, c]) => `${s}×${c}`).join('  ') || 'none'}`);
console.log(`Errors: ${errors} (${(errorRate * 100).toFixed(2)}%) · Rate-limited: ${limited}`);

const failed = pct(95) > p95BudgetMs || errorRate > errorBudget;
if (failed) console.error(`FAIL — budget p95 ≤ ${p95BudgetMs}ms, errors ≤ ${errorBudget * 100}%`);
process.exit(failed ? 1 : 0);
