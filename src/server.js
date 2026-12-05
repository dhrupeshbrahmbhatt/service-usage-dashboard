import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import { cleanRows } from './core/clean.js';
import { buildDashboard, inRange } from './core/metrics.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function loadData(file = path.join(root, 'data', 'service-usage.json')) {
  return cleanRows(JSON.parse(readFileSync(file, 'utf8')));
}

class BadRequest extends Error {}

function parseFilters(query, services) {
  const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const service = pick(query.service)?.toLowerCase();
  const from = pick(query.from);
  const to = pick(query.to);
  if (service && !services.includes(service)) {
    throw new BadRequest(`Unknown service "${service}". Known: ${services.join(', ')}.`);
  }
  for (const [name, value] of [['from', from], ['to', to]]) {
    if (value && (!DATE_RE.test(value) || Number.isNaN(Date.parse(value)))) {
      throw new BadRequest(`"${name}" must be a date in YYYY-MM-DD format.`);
    }
  }
  if (from && to && from > to) throw new BadRequest('"from" must be on or before "to".');
  return { service, from, to };
}

export function createApp({ rows, issues } = loadData()) {
  const app = express();
  const services = [...new Set(rows.map((r) => r.service))].sort();

  app.disable('x-powered-by');

  app.get('/api/health', (_req, res) => res.json({ ok: true, rows: rows.length }));

  app.get('/api/services', (_req, res) => {
    res.json(services.map((name) => ({ name, region: rows.find((r) => r.service === name)?.region ?? '' })));
  });

  app.get('/api/usage', (req, res) => {
    const { service, from, to } = parseFilters(req.query, services);
    res.json(rows.filter((r) => (!service || r.service === service) && inRange(r, from, to)));
  });

  app.get('/api/summary', (req, res) => {
    res.json(buildDashboard(rows, parseFilters(req.query, services)));
  });

  app.get('/api/data-issues', (_req, res) => res.json(issues));

  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  app.use(express.static(path.join(root, 'public')));
  app.use('/core', express.static(path.join(root, 'src', 'core')));

  app.use((err, _req, res, _next) => {
    if (err instanceof BadRequest) return res.status(400).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const data = loadData();
  createApp(data).listen(port, () => {
    console.log(`Service usage dashboard: http://localhost:${port}`);
    console.log(`Loaded ${data.rows.length} rows, ${data.issues.length} data issues handled.`);
  });
}
