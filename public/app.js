import { chart, sparkline, hideTooltip, fmtShortDate, fmtLongDate } from './charts.js';

// ---------- Data source ----------
// "api" mode talks to the Express server. "static" mode (GitHub Pages) runs the
// same cleaning + metrics modules in the browser against the raw JSON file.

const MODE = document.querySelector('meta[name="data-mode"]')?.content ?? 'api';

async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

async function createSource() {
  if (MODE === 'static') {
    const [{ cleanRows }, { buildDashboard }, raw] = await Promise.all([
      import('./core/clean.js'),
      import('./core/metrics.js'),
      getJSON('data/service-usage.json'),
    ]);
    const { rows, issues } = cleanRows(raw);
    return { summary: async (f) => buildDashboard(rows, f), issues: async () => issues };
  }
  return {
    summary: (f) => getJSON(`api/summary?${new URLSearchParams(Object.entries(f).filter(([, v]) => v))}`),
    issues: () => getJSON('api/data-issues'),
  };
}

// ---------- Formatting ----------

const nf0 = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
const usd2 = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmt = {
  int: (v) => (v === null ? '—' : nf0.format(v)),
  compact: (v) => (v === null ? '—' : compact.format(v)),
  pct: (v, digits = 2) => (v === null ? '—' : `${(v * 100).toFixed(digits)}%`),
  ms: (v) => (v === null ? '—' : `${nf0.format(v)} ms`),
  usd: (v) => (v === null ? '—' : usd.format(v)),
  usd2: (v) => (v === null ? '—' : usd2.format(v)),
};

/** "4.2×" for big jumps, "+12%" otherwise. */
function fmtChange(c) {
  if (c === null || c === undefined) return '—';
  if (c >= 1) return `${(c + 1).toFixed(1)}×`;
  const p = Math.round(c * 100);
  return `${p > 0 ? '+' : p < 0 ? '−' : '±'}${Math.abs(p)}%`;
}

/** Delta pill. `upIsBad` decides colouring; requests use neutral styling. */
function delta(c, { upIsBad = true, neutral = false } = {}) {
  if (c === null || c === undefined) return '<span class="delta delta--flat">n/a</span>';
  const arrow = c > 0.005 ? '▲' : c < -0.005 ? '▼' : '•';
  let tone = 'flat';
  if (!neutral) {
    const bad = upIsBad ? c : -c;
    if (bad >= 0.5) tone = 'bad';
    else if (bad >= 0.1) tone = 'warn';
    else if (bad <= -0.1) tone = 'good';
  }
  const dir = c > 0 ? 'up' : c < 0 ? 'down' : 'unchanged';
  return `<span class="delta delta--${tone}" title="${dir} vs previous 7 days">${arrow} ${fmtChange(c)}</span>`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

function highlight(text, q) {
  const safe = esc(text);
  if (!q) return safe;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return safe;
  return `${esc(text.slice(0, i))}<mark>${esc(text.slice(i, i + q.length))}</mark>${esc(text.slice(i + q.length))}`;
}

const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const SEV_VAR = { critical: '--crit', warning: '--warn', ok: '--ok' };

// ---------- State (mirrored in the URL so a view can be shared) ----------

const params = new URLSearchParams(location.search);
const state = {
  service: params.get('service') || '',
  from: params.get('from') || '',
  to: params.get('to') || '',
  q: params.get('q') || '',
  sort: { key: null, dir: 'desc' },
};

function syncUrl() {
  const p = new URLSearchParams();
  for (const k of ['service', 'from', 'to', 'q']) if (state[k]) p.set(k, state[k]);
  const qs = p.toString();
  history.replaceState(null, '', qs ? `?${qs}` : location.pathname);
}

const $ = (id) => document.getElementById(id);
let source;
let data;
let issues = [];
let requestId = 0;

// ---------- Rendering ----------

function renderAsOf(meta) {
  const range = meta.from === meta.dataFrom && meta.to === meta.dataTo
    ? `${meta.services.length} services · 30 days`
    : `Showing ${fmtShortDate(meta.from)} – ${fmtShortDate(meta.to)}`;
  $('asof').textContent = `Data through ${fmtLongDate(meta.dataTo)} · ${range}`;
}

function renderBrief(d) {
  const scope = d.services.length;
  const flagged = [...new Map(d.alerts.map((a) => [a.service, a])).values()];
  const spend = d.headline.spend;
  const spendLine = ` Spend is <strong>${fmt.usd(spend.current)}</strong> this week (${fmtChange(spend.change)} week over week)` +
    (scope > 1 ? `, led by <strong>${esc(spend.topService)}</strong>.` : '.');

  if (!flagged.length) {
    const who = scope === 1 ? `<strong>${esc(d.services[0].service)}</strong> is` : `All ${scope} services are`;
    $('brief').innerHTML = `<span class="hl-ok">●</span> ${who} steady: no error, latency or cost regressions week over week.${spendLine}`;
    return;
  }

  const parts = flagged.map((a) => {
    const flags = d.alerts.filter((x) => x.service === a.service);
    const since = flags.map((f) => f.since).filter(Boolean).sort()[0];
    const what = flags.map((f) => `${f.label.toLowerCase()} ${fmtChange(f.change)}`).join(' and ');
    return `<strong class="hl-crit">${esc(a.service)}</strong> is getting worse${since ? ` since ${fmtShortDate(since)}` : ''}: ${what} vs last week`;
  });
  const head = flagged.length === 1 ? '1 service needs attention.' : `${flagged.length} services need attention.`;
  const rest = scope - flagged.length;
  const others = rest > 0 ? ` The other ${rest} ${rest === 1 ? 'is' : 'are'} steady.` : '';
  $('brief').innerHTML = `<strong>${head}</strong> ${parts.join('; ')}.${others}${spendLine}`;
}

function alertMetricSeries(svc, metric) {
  return svc.series.map((p) => p[metric === 'p95' ? 'p95' : metric]);
}

function renderAlerts(d) {
  const container = $('alerts');
  const byService = d.services.filter((s) => s.flags.length && (!state.q || matches(s, state.q)));
  container.innerHTML = byService.map((s) => {
    const sev = s.status;
    const primary = s.flags[0];
    const since = s.flags.map((f) => f.since).filter(Boolean).sort()[0];
    const chips = s.flags.map((f) => {
      const f2 = f.metric === 'p95' ? fmt.ms : f.metric === 'errorRate' ? fmt.pct : fmt.usd;
      return `<span class="chip">${esc(f.label)} <b>${f2(f.current)}</b> <span style="color:var(--muted)">from ${f2(f.previous)}</span></span>`;
    }).join('');
    const sentence = `${esc(primary.label)} is ${fmtChange(primary.change)} the previous week` +
      (since ? ` and has stayed elevated every day since ${fmtLongDate(since)}` : '') + '.';
    return `
      <article class="card alert alert--${sev}" data-alert="${esc(s.service)}">
        <div>
          <span class="alert__eyebrow"><span class="pulse"></span>${sev === 'critical' ? 'Critical' : 'Warning'} · getting worse</span>
          <h3 class="alert__title">${esc(s.service)}<span class="region">${esc(s.region)}</span></h3>
          <p class="alert__text">${sentence}</p>
          <div class="alert__metrics">${chips}</div>
          <div class="alert__action">
            ${state.service === s.service ? '' : `<button class="link-btn" type="button" data-focus="${esc(s.service)}">Focus on ${esc(s.service)} →</button>`}
          </div>
        </div>
        <div>
          <div class="chart-card__head"><span class="chart-card__note">${esc(primary.label)}, daily</span></div>
          <div class="chart alert__chart" style="height:150px"></div>
        </div>
      </article>`;
  }).join('');

  for (const s of byService) {
    const card = container.querySelector(`[data-alert="${CSS.escape(s.service)}"]`);
    const primary = s.flags[0];
    const color = cssVar(SEV_VAR[s.status]);
    const f2 = primary.metric === 'p95' ? fmt.ms : primary.metric === 'errorRate' ? fmt.pct : fmt.usd;
    const since = s.flags.map((f) => f.since).filter(Boolean).sort()[0];
    chart(card.querySelector('.chart'), {
      dates: s.series.map((p) => p.date),
      series: [{ name: s.service, values: alertMetricSeries(s, primary.metric), color, area: true }],
      format: f2,
      axisFormat: primary.metric === 'errorRate' ? (v) => fmt.pct(v, 1) : primary.metric === 'p95' ? (v) => nf0.format(v) : f2,
      onset: since ? { date: since, label: `since ${fmtShortDate(since)}` } : undefined,
      label: `${primary.label} for ${s.service}`,
    });
  }
}

function renderKpis(d) {
  const { errorRate, latency, spend } = d.headline;
  const daily = d.daily;
  const latSvc = latency && d.services.find((s) => s.service === latency.service);
  const accent = cssVar('--accent');
  const tone = (c) => (c !== null && c >= 0.5 ? cssVar('--crit') : accent);

  $('kpis').innerHTML = `
    <article class="card kpi">
      <div class="kpi__label"><span>Error rate · last 7 days</span></div>
      <div class="kpi__value">${fmt.pct(errorRate.current)}</div>
      <div class="kpi__row">${delta(errorRate.change)}<span class="kpi__context">was ${fmt.pct(errorRate.previous)} · ${errorRate.flaggedServices
        ? `<strong style="color:var(--crit)">${errorRate.flaggedServices} service${errorRate.flaggedServices > 1 ? 's' : ''} elevated</strong>`
        : 'no service elevated'}</span></div>
      <div class="kpi__spark">${sparkline(daily.map((x) => x.errorRate), { width: 300, height: 44, color: tone(errorRate.change), area: true, highlightFrom: daily.length - 7 })}</div>
      <p class="kpi__question">Is reliability slipping, and where?</p>
    </article>
    <article class="card kpi">
      <div class="kpi__label"><span>${latency && latency.change > 0 ? 'Biggest latency jump' : 'Slowest service'} · p95</span><span class="mono">${esc(latency?.service ?? '')}</span></div>
      <div class="kpi__value">${latency ? nf0.format(latency.current) : '—'}<small>ms</small></div>
      <div class="kpi__row">${delta(latency?.change ?? null)}<span class="kpi__context">was ${fmt.ms(latency?.previous ?? null)} the week before</span></div>
      <div class="kpi__spark">${latSvc ? sparkline(latSvc.series.map((p) => p.p95), { width: 300, height: 44, color: tone(latency.change), area: true, highlightFrom: latSvc.series.length - 7 }) : ''}</div>
      <p class="kpi__question">Which service is getting slower?</p>
    </article>
    <article class="card kpi">
      <div class="kpi__label"><span>Spend · last 7 days</span></div>
      <div class="kpi__value">${fmt.usd(spend.current)}</div>
      <div class="kpi__row">${delta(spend.change)}<span class="kpi__context">${fmt.usd(spend.rangeTotal)} in range · ${fmt.usd2(spend.costPer1k)} per 1k req</span></div>
      <div class="kpi__spark">${sparkline(daily.map((x) => x.cost), { width: 300, height: 44, color: accent, area: true, highlightFrom: daily.length - 7 })}</div>
      <p class="kpi__question">Is spend tracking traffic? Top cost: <strong>${esc(spend.topService ?? '—')}</strong></p>
    </article>`;
}

function renderCharts(d) {
  const dates = d.daily.map((x) => x.date);
  const accent = cssVar('--accent');
  const single = d.services.length === 1;
  const flaggedNames = new Set(d.alerts.map((a) => a.service));
  const onsetDates = d.alerts.map((a) => a.since).filter(Boolean).sort();
  const onset = onsetDates.length && flaggedNames.size === 1 ? { date: onsetDates[0], label: `since ${fmtShortDate(onsetDates[0])}` } : undefined;

  const perService = (metric) => d.services.map((s) => {
    const byDate = new Map(s.series.map((p) => [p.date, p[metric]]));
    const flagged = flaggedNames.has(s.service);
    return {
      name: s.service,
      values: dates.map((dt) => byDate.get(dt) ?? null),
      color: flagged ? cssVar(SEV_VAR[s.status]) : single ? accent : undefined,
      muted: !single && !flagged,
    };
  });

  const legend = single ? '' : `<div class="legend">${[...flaggedNames].map((n) => {
    const s = d.services.find((x) => x.service === n);
    return `<span><i style="--c:${cssVar(SEV_VAR[s.status])}"></i>${esc(n)}</span>`;
  }).join('')}<span><i style="--c:var(--series-muted)"></i>${flaggedNames.size ? 'other services' : 'all services'}</span></div>`;

  $('trends-hint').textContent = single
    ? `${d.services[0].service}, ${fmtShortDate(d.meta.from)} – ${fmtShortDate(d.meta.to)}`
    : `All services, ${fmtShortDate(d.meta.from)} – ${fmtShortDate(d.meta.to)}. Lighter bars are weekends.`;

  $('charts').innerHTML = `
    <article class="card chart-card"><div class="chart-card__head"><h3 class="chart-card__title">Requests per day</h3><span class="chart-card__note">${fmt.compact(d.daily.reduce((a, x) => a + x.requests, 0))} total</span></div><div class="chart" id="c-req"></div></article>
    <article class="card chart-card"><div class="chart-card__head"><h3 class="chart-card__title">Error rate</h3><span class="chart-card__note">${single ? 'daily' : 'per service, daily'}</span></div><div class="chart" id="c-err"></div>${legend}</article>
    <article class="card chart-card"><div class="chart-card__head"><h3 class="chart-card__title">p95 latency</h3><span class="chart-card__note">${single ? 'daily, ms' : 'per service, ms'}</span></div><div class="chart" id="c-p95"></div>${legend}</article>
    <article class="card chart-card"><div class="chart-card__head"><h3 class="chart-card__title">Cost per day</h3><span class="chart-card__note">${fmt.usd(d.daily.reduce((a, x) => a + x.cost, 0))} total</span></div><div class="chart" id="c-cost"></div></article>`;

  chart($('c-req'), {
    dates, bars: true, format: fmt.int, axisFormat: fmt.compact, label: 'Requests per day',
    series: [{ name: 'Requests', values: d.daily.map((x) => x.requests), color: accent }],
  });
  chart($('c-err'), {
    dates, format: (v) => fmt.pct(v), axisFormat: (v) => fmt.pct(v, 1), onset, label: 'Error rate per service',
    series: perService('errorRate'),
  });
  chart($('c-p95'), {
    dates, format: fmt.ms, axisFormat: (v) => nf0.format(v), onset, label: 'p95 latency per service',
    series: perService('p95'),
  });
  chart($('c-cost'), {
    dates, format: fmt.usd2, axisFormat: fmt.usd, label: 'Cost per day',
    series: [{ name: 'Cost', values: d.daily.map((x) => x.cost), color: accent, area: true }],
  });
}

function matches(s, q) {
  const needle = q.trim().toLowerCase();
  return !needle || s.service.includes(needle) || s.region.toLowerCase().includes(needle);
}

const SORTERS = {
  service: (s) => s.service,
  requests: (s) => s.current.requests,
  errorRate: (s) => s.current.errorRate ?? -1,
  p95: (s) => s.current.p95 ?? -1,
  cost: (s) => s.current.cost,
};

function renderTable(d) {
  const q = state.q.trim();
  let list = d.services.filter((s) => matches(s, q));
  const { key, dir } = state.sort;
  if (key) {
    const get = SORTERS[key];
    list = [...list].sort((a, b) => {
      const va = get(a);
      const vb = get(b);
      const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
      return dir === 'asc' ? cmp : -cmp;
    });
  }
  document.querySelectorAll('#table th[data-sort]').forEach((th) => {
    if (th.dataset.sort === key) th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : 'descending');
    else th.removeAttribute('aria-sort');
  });

  $('empty').hidden = list.length > 0;
  $('empty-q').textContent = q;
  $('tbody').innerHTML = list.map((s) => {
    const color = s.status === 'ok' ? cssVar('--muted') : cssVar(SEV_VAR[s.status]);
    const label = s.status === 'ok' ? 'Healthy' : s.status === 'critical' ? 'Critical' : 'Warning';
    return `
      <tr data-service="${esc(s.service)}" class="${state.service === s.service ? 'is-selected' : ''}" tabindex="0"
          aria-label="${esc(s.service)}, ${label}. Press Enter to focus.">
        <td><div class="cell-service"><span class="status status--${s.status}" title="${label}"></span>
          <div><div class="cell-service__name">${highlight(s.service, q)}</div><div class="cell-service__region">${highlight(s.region, q)}</div></div></div></td>
        <td class="num"><span class="cell-stack">${fmt.compact(s.current.requests)}${delta(s.changes.requests, { neutral: true })}</span></td>
        <td class="num"><span class="cell-stack">${fmt.pct(s.current.errorRate)}${delta(s.changes.errorRate)}</span></td>
        <td class="num"><span class="cell-stack">${fmt.ms(s.current.p95)}${delta(s.changes.p95)}</span></td>
        <td class="num"><span class="cell-stack">${fmt.usd(s.current.cost)}${delta(s.changes.cost)}</span></td>
        <td>${sparkline(s.series.map((p) => p.p95), { color, zeroBase: true })}</td>
      </tr>`;
  }).join('');
}

function renderNotes() {
  const actionable = issues.filter((i) => i.action !== 'note');
  $('notes-count').textContent = actionable.length;
  $('notes-list').innerHTML = issues.map((i) => `
    <li class="note">
      <div class="note__meta"><span class="tag tag--${esc(i.action)}">${esc(i.action)}</span>
        ${i.date ? `<span class="mono">${esc(i.date)}</span>` : ''}${i.service ? `<span class="mono">${esc(i.service)}</span>` : ''}</div>
      <p class="note__text">${esc(i.detail)}</p>
    </li>`).join('') || '<li class="note"><p class="note__text">No issues found in the data.</p></li>';
}

function renderFilters(meta) {
  const select = $('service');
  if (select.options.length <= 1) {
    for (const s of meta.services) select.add(new Option(s.name, s.name));
  }
  select.value = state.service;
  for (const input of [$('from'), $('to')]) {
    input.min = meta.dataFrom;
    input.max = meta.dataTo;
  }
  $('from').value = meta.from;
  $('to').value = meta.to;
  const span = Math.round((Date.parse(meta.to) - Date.parse(meta.from)) / 864e5) + 1;
  document.querySelectorAll('[data-preset]').forEach((b) => {
    b.setAttribute('aria-pressed', String(meta.to === meta.dataTo && Number(b.dataset.preset) === span));
  });
}

function renderAll() {
  if (!data) return;
  renderAsOf(data.meta);
  renderFilters(data.meta);
  renderBrief(data);
  renderAlerts(data);
  renderKpis(data);
  renderCharts(data);
  renderTable(data);
}

function showError(err) {
  const box = $('error');
  box.hidden = false;
  box.innerHTML = `<span>Couldn’t load the dashboard: ${esc(err.message)}</span><button class="btn" type="button" id="retry">Retry</button>`;
  $('retry').onclick = () => { box.hidden = true; refresh(); };
}

async function refresh() {
  const id = ++requestId;
  const main = $('main');
  if (data) main.classList.add('is-refreshing');
  try {
    source ??= await createSource();
    const [summary, notes] = await Promise.all([
      source.summary({ service: state.service, from: state.from, to: state.to }),
      issues.length ? issues : source.issues(),
    ]);
    if (id !== requestId) return; // a newer request superseded this one
    data = summary;
    issues = notes;
    $('error').hidden = true;
    renderNotes();
    renderAll();
  } catch (err) {
    if (id === requestId) showError(err);
  } finally {
    if (id === requestId) {
      main.classList.remove('is-refreshing');
      main.setAttribute('aria-busy', 'false');
    }
  }
}

// ---------- Events ----------

function setFilters(patch) {
  Object.assign(state, patch);
  syncUrl();
  hideTooltip();
  refresh();
}

$('service').addEventListener('change', (e) => setFilters({ service: e.target.value }));

document.querySelectorAll('[data-preset]').forEach((b) => b.addEventListener('click', () => {
  const end = data?.meta.dataTo;
  if (!end) return;
  const days = Number(b.dataset.preset);
  const d = new Date(`${end}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - (days - 1));
  const from = d.toISOString().slice(0, 10);
  setFilters({ from: from <= data.meta.dataFrom ? '' : from, to: '' });
}));

function onDateChange() {
  let from = $('from').value;
  let to = $('to').value;
  if (from && to && from > to) [from, to] = [to, from];
  setFilters({
    from: from === data?.meta.dataFrom ? '' : from,
    to: to === data?.meta.dataTo ? '' : to,
  });
}
$('from').addEventListener('change', onDateChange);
$('to').addEventListener('change', onDateChange);

let searchTimer;
$('search').value = state.q;
$('search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.q = e.target.value;
    syncUrl();
    if (data) { renderTable(data); renderAlerts(data); }
  }, 120);
});

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (e.key === '/' && !typing) { e.preventDefault(); $('search').focus(); }
  if (e.key === 'Escape' && document.activeElement === $('search')) { $('search').value = ''; $('search').dispatchEvent(new Event('input')); }
});

document.querySelector('#table thead').addEventListener('click', (e) => {
  const th = e.target.closest('th[data-sort]');
  if (!th) return;
  const key = th.dataset.sort;
  state.sort = state.sort.key === key
    ? { key, dir: state.sort.dir === 'desc' ? 'asc' : 'desc' }
    : { key, dir: key === 'service' ? 'asc' : 'desc' };
  renderTable(data);
});

function focusService(name) {
  setFilters({ service: state.service === name ? '' : name });
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
$('tbody').addEventListener('click', (e) => {
  const row = e.target.closest('tr[data-service]');
  if (row) focusService(row.dataset.service);
});
$('tbody').addEventListener('keydown', (e) => {
  const row = e.target.closest('tr[data-service]');
  if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); focusService(row.dataset.service); }
});
$('alerts').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-focus]');
  if (btn) focusService(btn.dataset.focus);
});

const notes = $('notes');
$('notes-btn').addEventListener('click', () => notes.showModal());
$('notes-close').addEventListener('click', () => notes.close());
notes.addEventListener('click', (e) => { if (e.target === notes) notes.close(); });

$('theme-btn').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('theme', root.dataset.theme); } catch {}
  renderAll(); // charts read colours from CSS variables
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', renderAll);

const filters = document.querySelector('.filters');
const onScroll = () => filters.classList.toggle('is-stuck', window.scrollY > 70);
window.addEventListener('scroll', onScroll, { passive: true });
window.addEventListener('scroll', hideTooltip, { passive: true });
onScroll();

refresh();
