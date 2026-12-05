import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server.js';

let server;
let base;

before(async () => {
  server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
};

test('GET /api/services lists the 8 normalized services', async () => {
  const { status, body } = await get('/api/services');
  assert.equal(status, 200);
  assert.equal(body.length, 8);
  assert.ok(body.every((s) => s.name === s.name.toLowerCase()));
});

test('GET /api/summary returns headline numbers and alerts', async () => {
  const { status, body } = await get('/api/summary');
  assert.equal(status, 200);
  assert.ok(body.headline.errorRate.current > 0);
  assert.equal(body.alerts[0].service, 'search');
});

test('GET /api/summary?service= is case-insensitive', async () => {
  const { status, body } = await get('/api/summary?service=Search');
  assert.equal(status, 200);
  assert.equal(body.services.length, 1);
});

test('GET /api/usage filters rows', async () => {
  const { body } = await get('/api/usage?service=ledger&from=2026-10-01&to=2026-10-07');
  assert.equal(body.length, 7);
});

test('bad filters return 400 with a message', async () => {
  for (const q of ['service=nope', 'from=yesterday', 'from=2026-10-20&to=2026-10-01']) {
    const { status, body } = await get(`/api/summary?${q}`);
    assert.equal(status, 400, q);
    assert.ok(body.error);
  }
});

test('GET /api/data-issues explains what was cleaned', async () => {
  const { body } = await get('/api/data-issues');
  const kinds = new Set(body.map((i) => i.kind));
  for (const k of ['duplicate', 'mislabeled', 'negative-cost', 'missing-latency']) assert.ok(kinds.has(k), k);
});

test('unknown API routes return JSON 404', async () => {
  const { status } = await get('/api/nope');
  assert.equal(status, 404);
});
