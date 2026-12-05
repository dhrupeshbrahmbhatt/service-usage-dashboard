// Pure metric calculations shared by the API (Node) and the static build (browser).
//
// Conventions:
// - Error rate is sum(errors) / sum(requests) over a period, never an average of daily rates.
// - p95 cannot be summed or averaged meaningfully, so a period's p95 is the median of its
//   daily p95 values (missing days skipped).
// - Trends compare the last 7 days with the 7 days before, so weekend dips cancel out.

export const WINDOW_DAYS = 7;

// Thresholds for flagging a service, as week-over-week change (0.5 = +50%).
export const THRESHOLDS = {
  p95: { warning: 0.5, critical: 1.0 },
  errorRate: { warning: 0.5, critical: 1.0 },
  cost: { warning: 0.25, critical: 0.5 },
};

// A day counts as "elevated" when it is this many times the pre-window baseline.
const ONSET_FACTOR = 1.5;

const SEVERITY_RANK = { critical: 2, warning: 1, ok: 0 };

export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** Relative change from `prev` to `cur`; null when it can't be computed. */
export function change(cur, prev) {
  if (!Number.isFinite(cur) || !Number.isFinite(prev) || prev === 0) return null;
  return cur / prev - 1;
}

export function inRange(row, from, to) {
  return (!from || row.date >= from) && (!to || row.date <= to);
}

export function aggregate(rows) {
  let requests = 0;
  let errors = 0;
  let cost = 0;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    cost += r.cost_usd;
  }
  return {
    days: new Set(rows.map((r) => r.date)).size,
    requests,
    errors,
    errorRate: requests ? errors / requests : null,
    p95: median(rows.map((r) => r.p95_ms ?? NaN)),
    cost: Math.round(cost * 100) / 100,
    costPer1k: requests ? (cost / requests) * 1000 : null,
  };
}

/** Totals per day across the given rows. */
export function dailyTotals(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.date)) byDate.set(r.date, []);
    byDate.get(r.date).push(r);
  }
  return [...byDate.keys()].sort().map((date) => {
    const a = aggregate(byDate.get(date));
    return { date, requests: a.requests, errors: a.errors, errorRate: a.errorRate, cost: a.cost };
  });
}

function severityFor(value, { warning, critical }) {
  if (value === null) return 'ok';
  if (value >= critical) return 'critical';
  if (value >= warning) return 'warning';
  return 'ok';
}

/**
 * Earliest day from which the metric stayed above ONSET_FACTOR x its baseline
 * through the end date, i.e. when the current problem started.
 */
function findOnset(points, baseline) {
  if (!Number.isFinite(baseline) || baseline <= 0) return null;
  let onset = null;
  for (let i = points.length - 1; i >= 0; i--) {
    const { date, value } = points[i];
    if (value === null) continue;
    if (value >= baseline * ONSET_FACTOR) onset = date;
    else break;
  }
  return onset;
}

const METRIC_LABELS = {
  p95: 'p95 latency',
  errorRate: 'Error rate',
  cost: 'Daily cost',
};

/**
 * Flags for one service, comparing the current week with the previous week.
 * `rows` must be that service's rows (any date range; the windows are applied here).
 */
export function detectFlags(rows, end) {
  const curFrom = addDays(end, -(WINDOW_DAYS - 1));
  const prevFrom = addDays(end, -(2 * WINDOW_DAYS - 1));
  const prevTo = addDays(end, -WINDOW_DAYS);
  const cur = aggregate(rows.filter((r) => inRange(r, curFrom, end)));
  const prev = aggregate(rows.filter((r) => inRange(r, prevFrom, prevTo)));
  // Baseline = days before the comparison weeks; fall back to the previous week if the data is short.
  const early = rows.filter((r) => r.date < prevFrom);
  const before = early.length ? early : rows.filter((r) => inRange(r, prevFrom, prevTo));
  const upToEnd = rows.filter((r) => r.date <= end).sort((a, b) => a.date.localeCompare(b.date));

  const daily = {
    p95: (r) => r.p95_ms,
    errorRate: (r) => (r.requests ? r.errors / r.requests : null),
    cost: (r) => r.cost_usd,
  };

  const flags = [];
  for (const metric of /** @type {const} */ (['p95', 'errorRate', 'cost'])) {
    const delta = change(cur[metric], prev[metric]);
    const severity = severityFor(delta, THRESHOLDS[metric]);
    if (severity === 'ok') continue;
    const baseline = median(before.map((r) => daily[metric](r) ?? NaN));
    const since = findOnset(upToEnd.map((r) => ({ date: r.date, value: daily[metric](r) })), baseline);
    flags.push({
      metric,
      label: METRIC_LABELS[metric],
      severity,
      current: cur[metric],
      previous: prev[metric],
      change: delta,
      since,
    });
  }
  flags.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.change - a.change);
  return flags;
}

function worstSeverity(flags) {
  return flags.reduce((worst, f) => (SEVERITY_RANK[f.severity] > SEVERITY_RANK[worst] ? f.severity : worst), 'ok');
}

/**
 * Everything the dashboard needs, for one filter selection.
 * @param {import('./clean.js').Row[]} rows clean rows (all services, all dates)
 * @param {{ service?: string, from?: string, to?: string }} [filters]
 */
export function buildDashboard(rows, filters = {}) {
  const dates = rows.map((r) => r.date).sort();
  const dataFrom = dates[0] ?? null;
  const dataTo = dates.at(-1) ?? null;
  const from = filters.from || dataFrom;
  const to = filters.to || dataTo;
  const service = filters.service || null;

  const allServices = [...new Set(rows.map((r) => r.service))].sort();
  const regionOf = new Map(rows.map((r) => [r.service, r.region]));
  const scope = service ? allServices.filter((s) => s === service) : allServices;

  // The comparison windows end at the selected end date ("today" = last day of data).
  const window = {
    current: { from: addDays(to, -(WINDOW_DAYS - 1)), to },
    previous: { from: addDays(to, -(2 * WINDOW_DAYS - 1)), to: addDays(to, -WINDOW_DAYS) },
  };

  const services = scope.map((name) => {
    const all = rows.filter((r) => r.service === name && r.date <= to);
    const ranged = all.filter((r) => inRange(r, from, to));
    const cur = aggregate(all.filter((r) => inRange(r, window.current.from, window.current.to)));
    const prev = aggregate(all.filter((r) => inRange(r, window.previous.from, window.previous.to)));
    const flags = detectFlags(all, to);
    return {
      service: name,
      region: regionOf.get(name) ?? '',
      status: worstSeverity(flags),
      flags,
      range: aggregate(ranged),
      current: cur,
      previous: prev,
      changes: {
        requests: change(cur.requests, prev.requests),
        errorRate: change(cur.errorRate, prev.errorRate),
        p95: change(cur.p95, prev.p95),
        cost: change(cur.cost, prev.cost),
      },
      series: ranged
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((r) => ({
          date: r.date,
          requests: r.requests,
          errorRate: r.requests ? r.errors / r.requests : null,
          p95: r.p95_ms,
          cost: r.cost_usd,
        })),
    };
  });

  services.sort((a, b) =>
    SEVERITY_RANK[b.status] - SEVERITY_RANK[a.status] || b.range.cost - a.range.cost);

  const scopedRows = rows.filter((r) => scope.includes(r.service));
  const cur = aggregate(scopedRows.filter((r) => inRange(r, window.current.from, window.current.to)));
  const prev = aggregate(scopedRows.filter((r) => inRange(r, window.previous.from, window.previous.to)));
  const range = aggregate(scopedRows.filter((r) => inRange(r, from, to)));

  // Latency headline: the biggest regression if anything got slower, otherwise the slowest service.
  const withP95 = services.filter((s) => s.current.p95 !== null);
  const latencyPick =
    [...withP95].filter((s) => (s.changes.p95 ?? 0) > 0).sort((a, b) => b.changes.p95 - a.changes.p95)[0] ??
    [...withP95].sort((a, b) => b.current.p95 - a.current.p95)[0] ?? null;

  const alerts = services
    .flatMap((s) => s.flags.map((f) => ({ service: s.service, region: s.region, ...f })))
    .sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || b.change - a.change);

  return {
    meta: { dataFrom, dataTo, from, to, service, services: allServices.map((s) => ({ name: s, region: regionOf.get(s) })), window },
    headline: {
      errorRate: {
        current: cur.errorRate,
        previous: prev.errorRate,
        change: change(cur.errorRate, prev.errorRate),
        flaggedServices: services.filter((s) => s.flags.some((f) => f.metric === 'errorRate')).length,
      },
      latency: latencyPick && {
        service: latencyPick.service,
        current: latencyPick.current.p95,
        previous: latencyPick.previous.p95,
        change: latencyPick.changes.p95,
      },
      spend: {
        current: cur.cost,
        previous: prev.cost,
        change: change(cur.cost, prev.cost),
        rangeTotal: range.cost,
        costPer1k: range.costPer1k,
        topService: [...services].sort((a, b) => b.range.cost - a.range.cost)[0]?.service ?? null,
      },
      requests: { current: cur.requests, previous: prev.requests, change: change(cur.requests, prev.requests) },
    },
    alerts,
    services,
    daily: dailyTotals(scopedRows.filter((r) => inRange(r, from, to))),
  };
}
