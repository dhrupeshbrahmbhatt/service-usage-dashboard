import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aggregate, addDays, buildDashboard, change, detectFlags, median } from '../src/core/metrics.js';
import { cleanRows } from '../src/core/clean.js';

const r = (date, over = {}) => ({
  date, service: 'svc', region: 'r', requests: 1000, errors: 10, p95_ms: 100, cost_usd: 10, ...over,
});

/** 21 days of flat data ending 2026-10-21. */
function flat(over = () => ({})) {
  return Array.from({ length: 21 }, (_, i) => {
    const date = addDays('2026-10-01', i);
    return r(date, over(date, i));
  });
}

test('error rate is total errors / total requests, not a mean of daily rates', () => {
  const a = aggregate([r('2026-10-01', { requests: 100, errors: 10 }), r('2026-10-02', { requests: 900, errors: 0 })]);
  assert.equal(a.errorRate, 0.01); // mean of daily rates would be 0.05
});

test('p95 for a period is the median of daily values, skipping missing days', () => {
  const a = aggregate([r('2026-10-01', { p95_ms: 100 }), r('2026-10-02', { p95_ms: null }), r('2026-10-03', { p95_ms: 300 }), r('2026-10-04', { p95_ms: 200 })]);
  assert.equal(a.p95, 200);
  assert.equal(median([]), null);
});

test('change handles zero and missing baselines', () => {
  assert.equal(change(150, 100), 0.5);
  assert.equal(change(1, 0), null);
  assert.equal(change(null, 1), null);
});

test('steady data raises no flags', () => {
  assert.deepEqual(detectFlags(flat(), '2026-10-21'), []);
});

test('a latency regression is flagged with severity and onset date', () => {
  const rows = flat((date) => (date >= '2026-10-17' ? { p95_ms: 400 } : {}));
  const [flag] = detectFlags(rows, '2026-10-21');
  assert.equal(flag.metric, 'p95');
  assert.equal(flag.severity, 'critical');
  assert.equal(flag.since, '2026-10-17');
});

test('a moderate error-rate rise is a warning, not critical', () => {
  const rows = flat((date) => (date >= '2026-10-15' ? { errors: 16 } : {}));
  const flags = detectFlags(rows, '2026-10-21');
  assert.equal(flags.length, 1);
  assert.equal(flags[0].metric, 'errorRate');
  assert.equal(flags[0].severity, 'warning');
});

test('weekend-shaped traffic does not trigger flags (week over week cancels it)', () => {
  const rows = flat((date) => {
    const day = new Date(`${date}T00:00:00Z`).getUTCDay();
    return day === 0 || day === 6 ? { requests: 400, errors: 4, cost_usd: 4 } : {};
  });
  assert.deepEqual(detectFlags(rows, '2026-10-21'), []);
});

test('real data: only search is flagged, and its decline started around Oct 21-22', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows } = cleanRows(raw);
  const d = buildDashboard(rows);
  assert.deepEqual([...new Set(d.alerts.map((a) => a.service))], ['search']);
  const p95 = d.alerts.find((a) => a.metric === 'p95');
  assert.equal(p95.severity, 'critical');
  assert.ok(p95.since >= '2026-10-21' && p95.since <= '2026-10-23', `onset ${p95.since}`);
  assert.equal(d.services[0].service, 'search', 'flagged services sort first');
  assert.equal(d.headline.latency.service, 'search');
});

test('dashboard filters by service and date range', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows } = cleanRows(raw);
  const d = buildDashboard(rows, { service: 'ledger', from: '2026-10-10', to: '2026-10-20' });
  assert.equal(d.services.length, 1);
  assert.equal(d.services[0].service, 'ledger');
  assert.equal(d.daily.length, 11);
  assert.equal(d.daily[0].date, '2026-10-10');
  assert.equal(d.meta.window.current.to, '2026-10-20');
  assert.equal(d.alerts.length, 0);
});
