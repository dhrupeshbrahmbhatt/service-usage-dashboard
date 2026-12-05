// Pure data-cleaning step. Runs on the server (Node) and in the browser (static build),
// so it must not touch the filesystem, network, or DOM.
//
// Input:  the raw array from data/service-usage.json
// Output: { rows, issues }
//   rows   - one clean row per (date, service), sorted by date then service
//   issues - a human-readable log of every change made, shown on the page

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// A misfiled row is reassigned only if its request volume sits within this
// factor of the candidate service's typical (median) daily volume.
const REASSIGN_TOLERANCE = 1.5;

/**
 * @typedef {{ date: string, service: string, region: string, requests: number,
 *             errors: number, p95_ms: number | null, cost_usd: number }} Row
 * @typedef {{ kind: string, action: 'fixed' | 'removed' | 'kept' | 'note',
 *             date?: string, service?: string, detail: string }} Issue
 */

export function normalizeService(name) {
  return String(name ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-');
}

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function toNumber(v) {
  if (v === null || v === undefined || v === '') return NaN;
  return typeof v === 'number' ? v : Number(v);
}

function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

function sameValues(a, b) {
  return a.region === b.region && a.requests === b.requests && a.errors === b.errors &&
    a.p95_ms === b.p95_ms && a.cost_usd === b.cost_usd;
}

function ratio(a, b) {
  return a > b ? a / b : b / a;
}

/**
 * @param {unknown} raw
 * @returns {{ rows: Row[], issues: Issue[] }}
 */
export function cleanRows(raw) {
  /** @type {Issue[]} */
  const issues = [];
  if (!Array.isArray(raw)) {
    return { rows: [], issues: [{ kind: 'invalid-file', action: 'removed', detail: 'Data file is not a JSON array.' }] };
  }

  // Pass 1: validate fields and normalize each row on its own.
  /** @type {Row[]} */
  const parsed = [];
  raw.forEach((r, index) => {
    if (!r || typeof r !== 'object') {
      issues.push({ kind: 'invalid-row', action: 'removed', detail: `Row ${index} is not an object.` });
      return;
    }
    const service = normalizeService(r.service);
    const date = r.date;
    if (!service || !isValidDate(date)) {
      issues.push({ kind: 'invalid-row', action: 'removed', date, service: r.service,
        detail: `Row ${index} has a missing service or an invalid date.` });
      return;
    }
    if (service !== r.service) {
      issues.push({ kind: 'service-name', action: 'fixed', date, service,
        detail: `Service name "${r.service}" normalized to "${service}".` });
    }

    const requests = toNumber(r.requests);
    const errors = toNumber(r.errors);
    if (!Number.isFinite(requests) || !Number.isFinite(errors) || requests < 0 || errors < 0 || errors > requests) {
      issues.push({ kind: 'invalid-counts', action: 'removed', date, service,
        detail: `Requests/errors are missing or impossible (requests=${r.requests}, errors=${r.errors}).` });
      return;
    }

    let cost = toNumber(r.cost_usd);
    if (!Number.isFinite(cost)) {
      issues.push({ kind: 'missing-cost', action: 'kept', date, service,
        detail: 'Cost is missing; counted as $0 in spend totals.' });
      cost = 0;
    } else if (cost < 0) {
      issues.push({ kind: 'negative-cost', action: 'fixed', date, service,
        detail: `Cost was ${cost}; a negative daily cost is treated as a sign error and counted as ${Math.abs(cost)}.` });
      cost = Math.abs(cost);
    }

    let p95 = toNumber(r.p95_ms);
    if (!Number.isFinite(p95) || p95 <= 0) {
      issues.push({ kind: 'missing-latency', action: 'kept', date, service,
        detail: 'p95 latency is missing; row kept for traffic and cost, skipped in latency stats (not treated as 0).' });
      p95 = null;
    }

    parsed.push({ date, service, region: String(r.region ?? '').trim(), requests, errors, p95_ms: p95, cost_usd: cost });
  });

  // Pass 2: group by (date, service) and resolve collisions.
  /** @type {Map<string, Row[]>} */
  const groups = new Map();
  for (const row of parsed) {
    const key = `${row.date}|${row.service}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  // Typical daily volume per service, from days without collisions.
  const volumes = new Map();
  for (const rows of groups.values()) {
    if (rows.length !== 1) continue;
    const { service, requests } = rows[0];
    if (!volumes.has(service)) volumes.set(service, []);
    volumes.get(service).push(requests);
  }
  const typical = new Map([...volumes].map(([s, v]) => [s, median(v)]));
  const allDates = [...new Set(parsed.map((r) => r.date))].sort();
  const services = [...typical.keys()].sort();

  /** @type {Map<string, Row>} */
  const resolved = new Map();
  /** @type {Row[]} */
  const orphans = [];

  for (const [key, rows] of groups) {
    if (rows.length === 1) {
      resolved.set(key, rows[0]);
      continue;
    }
    // Drop exact duplicates first.
    const unique = [];
    for (const row of rows) {
      if (unique.some((u) => sameValues(u, row))) {
        issues.push({ kind: 'duplicate', action: 'removed', date: row.date, service: row.service,
          detail: 'Exact duplicate row removed.' });
      } else {
        unique.push(row);
      }
    }
    // Conflicting rows: keep the one that looks like this service, set the rest aside.
    const norm = typical.get(unique[0].service);
    unique.sort((a, b) => ratio(a.requests, norm) - ratio(b.requests, norm));
    resolved.set(key, unique[0]);
    orphans.push(...unique.slice(1));
  }

  // A conflicting row may belong to a service that has no row that day (a mislabel).
  for (const row of orphans) {
    const candidates = services.filter((s) =>
      !resolved.has(`${row.date}|${s}`) && ratio(row.requests, typical.get(s)) <= REASSIGN_TOLERANCE);
    if (candidates.length === 1) {
      const target = candidates[0];
      const region = parsed.find((r) => r.service === target)?.region ?? row.region;
      resolved.set(`${row.date}|${target}`, { ...row, service: target, region });
      issues.push({ kind: 'mislabeled', action: 'fixed', date: row.date, service: target,
        detail: `A second "${row.service}" row (${row.requests.toLocaleString('en-US')} requests) matches ` +
          `${target}'s usual volume, and ${target} had no row that day. Reassigned to ${target}.` });
    } else {
      issues.push({ kind: 'conflict', action: 'removed', date: row.date, service: row.service,
        detail: `Conflicting second row for ${row.service} could not be attributed to another service; removed.` });
    }
  }

  // Report gaps that remain after cleaning.
  const rows = [...resolved.values()].sort((a, b) =>
    a.date === b.date ? a.service.localeCompare(b.service) : a.date.localeCompare(b.date));
  for (const service of services) {
    for (const date of allDates) {
      if (!resolved.has(`${date}|${service}`)) {
        issues.push({ kind: 'missing-day', action: 'note', date, service,
          detail: `No data for ${service} on ${date}; charts show a gap.` });
      }
    }
  }

  issues.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
  return { rows, issues };
}
