import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanRows, normalizeService } from '../src/core/clean.js';

const row = (over = {}) => ({
  date: '2026-10-01', service: 'auth-api', region: 'ap-south-1',
  requests: 1000, errors: 10, p95_ms: 100, cost_usd: 5, ...over,
});

/** Several days of normal traffic for two services, so medians are meaningful. */
function baseline(days = 5) {
  const rows = [];
  for (let d = 1; d <= days; d++) {
    const date = `2026-10-0${d}`;
    rows.push(row({ date, service: 'payments-api', requests: 90_000 }));
    rows.push(row({ date, service: 'web-gateway', requests: 600_000 }));
  }
  return rows;
}

test('normalizeService trims, lowercases and joins words with dashes', () => {
  assert.equal(normalizeService('  Payments-API '), 'payments-api');
  assert.equal(normalizeService('Web Gateway'), 'web-gateway');
});

test('exact duplicate rows are removed and logged', () => {
  const { rows, issues } = cleanRows([row(), row()]);
  assert.equal(rows.length, 1);
  assert.ok(issues.some((i) => i.kind === 'duplicate' && i.action === 'removed'));
});

test('service names are normalized, so "Payments-API" groups with "payments-api"', () => {
  const { rows, issues } = cleanRows([row({ service: 'Payments-API' })]);
  assert.equal(rows[0].service, 'payments-api');
  assert.ok(issues.some((i) => i.kind === 'service-name'));
});

test('a mislabeled row is reassigned to the service missing that day when volumes match', () => {
  const raw = baseline();
  // Day 5: web-gateway's row is missing and appears as a second payments-api row instead.
  const day5 = raw.filter((r) => r.date !== '2026-10-05' || r.service !== 'web-gateway');
  day5.push(row({ date: '2026-10-05', service: 'Payments-API', requests: 590_000 }));
  const { rows, issues } = cleanRows(day5);

  const onDay5 = rows.filter((r) => r.date === '2026-10-05');
  assert.equal(onDay5.length, 2);
  assert.equal(onDay5.find((r) => r.service === 'payments-api').requests, 90_000);
  assert.equal(onDay5.find((r) => r.service === 'web-gateway').requests, 590_000);
  assert.ok(issues.some((i) => i.kind === 'mislabeled' && i.service === 'web-gateway'));
});

test('a conflicting row that fits no other service is removed, keeping the plausible one', () => {
  const raw = baseline();
  raw.push(row({ date: '2026-10-03', service: 'payments-api', requests: 5_000_000 }));
  const { rows, issues } = cleanRows(raw);
  const kept = rows.filter((r) => r.date === '2026-10-03' && r.service === 'payments-api');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].requests, 90_000);
  assert.ok(issues.some((i) => i.kind === 'conflict' && i.action === 'removed'));
});

test('negative cost is treated as a sign error', () => {
  const { rows, issues } = cleanRows([row({ cost_usd: -130.28 })]);
  assert.equal(rows[0].cost_usd, 130.28);
  assert.ok(issues.some((i) => i.kind === 'negative-cost'));
});

test('missing p95 stays null (not 0) and the row is kept', () => {
  const { rows, issues } = cleanRows([row({ p95_ms: null })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].p95_ms, null);
  assert.equal(rows[0].requests, 1000);
  assert.ok(issues.some((i) => i.kind === 'missing-latency' && i.action === 'kept'));
});

test('numeric strings and integer costs are coerced to numbers', () => {
  const { rows } = cleanRows([row({ requests: '1200', errors: '3', cost_usd: 7 })]);
  assert.equal(rows[0].requests, 1200);
  assert.equal(rows[0].errors, 3);
  assert.equal(rows[0].cost_usd, 7);
});

test('rows with impossible counts or bad dates are removed', () => {
  const { rows, issues } = cleanRows([
    row({ errors: 2000, requests: 1000 }),
    row({ requests: -5 }),
    row({ date: '2026-13-45' }),
    row({ service: '' }),
    'not a row',
  ]);
  assert.equal(rows.length, 0);
  assert.equal(issues.filter((i) => i.action === 'removed').length, 5);
});

test('gaps left after cleaning are reported', () => {
  const raw = baseline(3).filter((r) => !(r.date === '2026-10-02' && r.service === 'web-gateway'));
  const { issues } = cleanRows(raw);
  assert.ok(issues.some((i) => i.kind === 'missing-day' && i.service === 'web-gateway' && i.date === '2026-10-02'));
});

test('a non-array input yields no rows and one issue', () => {
  const { rows, issues } = cleanRows({ nope: true });
  assert.equal(rows.length, 0);
  assert.equal(issues.length, 1);
});

test('real data file: 241 raw rows clean to exactly 30 days x 8 services', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows, issues } = cleanRows(raw);
  assert.equal(raw.length, 241);
  assert.equal(rows.length, 240);
  assert.equal(new Set(rows.map((r) => `${r.date}|${r.service}`)).size, 240);
  assert.equal(new Set(rows.map((r) => r.service)).size, 8);
  assert.ok(rows.every((r) => r.cost_usd >= 0));
  assert.ok(!issues.some((i) => i.kind === 'missing-day'), 'every service has every day after cleaning');

  const wg = rows.find((r) => r.date === '2026-10-19' && r.service === 'web-gateway');
  assert.equal(wg.requests, 588035);
  assert.equal(wg.region, 'ap-south-1');
  const pay = rows.find((r) => r.date === '2026-10-19' && r.service === 'payments-api');
  assert.equal(pay.requests, 95398);
});
