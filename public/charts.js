// Small dependency-free SVG charts: line, bar and sparkline, with hover tooltips.

const NS = 'http://www.w3.org/2000/svg';
const M = { top: 12, right: 10, bottom: 24, left: 48 };
const observers = new WeakMap();

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const fmtShortDate = (d) => shortDate.format(new Date(`${d}T00:00:00Z`));
export const fmtLongDate = (d) => longDate.format(new Date(`${d}T00:00:00Z`));
const isWeekend = (d) => [0, 6].includes(new Date(`${d}T00:00:00Z`).getUTCDay());

function el(name, attrs = {}, parent) {
  const node = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, v);
  parent?.appendChild(node);
  return node;
}

function niceMax(v) {
  if (!Number.isFinite(v) || v <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(v));
  // Multipliers chosen so a quarter of the max is a round number (4 gridlines).
  for (const m of [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 5, 6, 8, 10]) if (v <= m * exp) return m * exp;
  return 10 * exp;
}

function linePath(points) {
  let d = '';
  let pen = false;
  for (const p of points) {
    if (p.y === null) { pen = false; continue; }
    d += `${pen ? 'L' : 'M'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
    pen = true;
  }
  return d;
}

const tooltip = () => document.getElementById('tooltip');

function showTooltip(html, clientX, clientY) {
  const t = tooltip();
  t.innerHTML = html;
  t.hidden = false;
  const { width, height } = t.getBoundingClientRect();
  let x = clientX + 14;
  let y = clientY - height - 12;
  if (x + width > window.innerWidth - 8) x = clientX - width - 14;
  if (y < 8) y = clientY + 16;
  t.style.left = `${x}px`;
  t.style.top = `${y}px`;
}

export function hideTooltip() {
  tooltip().hidden = true;
}

/** Re-render when the container's width changes. */
function responsive(container, render) {
  observers.get(container)?.disconnect();
  let lastWidth = 0;
  const ro = new ResizeObserver(([entry]) => {
    const w = Math.round(entry.contentRect.width);
    if (w && w !== lastWidth) { lastWidth = w; render(w); }
  });
  ro.observe(container);
  observers.set(container, ro);
}

/**
 * @param {HTMLElement} container
 * @param {{
 *   dates: string[],
 *   series: { name: string, values: (number|null)[], color: string, muted?: boolean, area?: boolean }[],
 *   format: (v: number) => string,
 *   axisFormat?: (v: number) => string,
 *   onset?: { date: string, label: string },
 *   bars?: boolean,
 * }} spec
 */
export function chart(container, spec) {
  responsive(container, (width) => draw(container, spec, width));
}

function draw(container, spec, width) {
  const height = container.clientHeight || 190;
  const { dates, series, format, axisFormat = format, onset, bars } = spec;
  container.replaceChildren();
  if (!dates.length) {
    container.innerHTML = '<p class="chart-card__note" style="padding-top:70px;text-align:center">No data in range</p>';
    return;
  }

  const svg = el('svg', { viewBox: `0 0 ${width} ${height}`, role: 'img', 'aria-label': spec.label ?? '' }, container);
  const iw = width - M.left - M.right;
  const ih = height - M.top - M.bottom;
  const n = dates.length;
  const step = bars ? iw / n : iw / Math.max(n - 1, 1);
  const xAt = (i) => M.left + (bars ? step * (i + 0.5) : step * i);
  const maxV = niceMax(Math.max(...series.flatMap((s) => s.values.filter(Number.isFinite))));
  const yAt = (v) => M.top + ih - (v / maxV) * ih;

  // Grid + y axis
  const axis = el('g', { class: 'axis' }, svg);
  for (let i = 0; i <= 4; i++) {
    const v = (maxV / 4) * i;
    const y = yAt(v);
    el('line', { class: 'gridline', x1: M.left, x2: width - M.right, y1: y, y2: y }, svg);
    el('text', { x: M.left - 8, y: y + 4, 'text-anchor': 'end' }, axis).textContent = axisFormat(v);
  }
  // X labels: about one per 70px
  const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 70))));
  for (let i = 0; i < n; i += every) {
    el('text', { x: xAt(i), y: height - 6, 'text-anchor': 'middle' }, axis).textContent = fmtShortDate(dates[i]);
  }

  // Onset band: when the flagged problem started
  if (onset) {
    const i = dates.indexOf(onset.date);
    if (i >= 0) {
      const x = xAt(i) - (bars ? step / 2 : 0);
      el('rect', { class: 'onset', x, y: M.top, width: width - M.right - x, height: ih }, svg);
      el('line', { class: 'onset-line', x1: x, x2: x, y1: M.top, y2: M.top + ih }, svg);
      const label = el('text', { class: 'onset-label', x: x - 6, y: M.top + 10, 'text-anchor': 'end' }, svg);
      label.textContent = onset.label;
    }
  }

  // Series: muted ones first so highlighted lines sit on top
  const ordered = [...series].sort((a, b) => Number(!a.muted) - Number(!b.muted));
  for (const s of ordered) {
    if (bars) {
      const bw = Math.max(2, step * 0.62);
      s.values.forEach((v, i) => {
        if (!Number.isFinite(v)) return;
        el('rect', {
          class: `bar${isWeekend(dates[i]) ? ' bar--weekend' : ''}`,
          x: xAt(i) - bw / 2, y: yAt(v), width: bw, height: Math.max(0, M.top + ih - yAt(v)), rx: 2,
          style: s.color ? `fill:${s.color}` : undefined,
        }, svg);
      });
      continue;
    }
    const pts = s.values.map((v, i) => ({ x: xAt(i), y: Number.isFinite(v) ? yAt(v) : null }));
    if (s.area) {
      const valid = pts.filter((p) => p.y !== null);
      if (valid.length > 1) {
        const d = `${linePath(pts)}L${valid.at(-1).x},${M.top + ih}L${valid[0].x},${M.top + ih}Z`;
        el('path', { d, class: 'area', fill: s.color }, svg);
      }
    }
    el('path', { d: linePath(pts), class: `series${s.muted ? ' series--muted' : ''}`, stroke: s.muted ? undefined : s.color }, svg);
  }

  // Hover layer
  const hover = el('g', { style: 'pointer-events:none', visibility: 'hidden' }, svg);
  const cross = el('line', { class: 'crosshair', y1: M.top, y2: M.top + ih }, hover);
  const dots = series.filter((s) => !s.muted).map((s) => el('circle', { r: 4, class: 'dot', fill: s.color }, hover));
  const overlay = el('rect', { x: M.left, y: M.top, width: iw, height: ih, fill: 'transparent' }, svg);

  const onMove = (e) => {
    const rect = svg.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * width;
    const i = Math.min(n - 1, Math.max(0, Math.round(bars ? (px - M.left) / step - 0.5 : (px - M.left) / step)));
    const x = xAt(i);
    hover.setAttribute('visibility', 'visible');
    cross.setAttribute('x1', x);
    cross.setAttribute('x2', x);
    series.filter((s) => !s.muted).forEach((s, k) => {
      const v = s.values[i];
      dots[k].setAttribute('visibility', Number.isFinite(v) && !bars ? 'visible' : 'hidden');
      if (Number.isFinite(v)) { dots[k].setAttribute('cx', x); dots[k].setAttribute('cy', yAt(v)); }
    });
    const rows = series
      .map((s) => ({ s, v: s.values[i] }))
      .filter(({ s, v }) => !s.muted || series.length <= 10 || Number.isFinite(v))
      .sort((a, b) => (b.v ?? -1) - (a.v ?? -1))
      .map(({ s, v }) => `<div class="tooltip__row"><span><i style="--c:${s.muted ? 'var(--series-muted)' : s.color}"></i>${s.name}</span><b>${Number.isFinite(v) ? format(v) : '—'}</b></div>`)
      .join('');
    showTooltip(`<div class="tooltip__date">${fmtLongDate(dates[i])}${isWeekend(dates[i]) ? ' · weekend' : ''}</div>${rows}`, e.clientX, e.clientY);
  };
  overlay.addEventListener('pointermove', onMove);
  overlay.addEventListener('pointerleave', () => { hover.setAttribute('visibility', 'hidden'); hideTooltip(); });
}

/** Static sparkline as an SVG string (used in table rows and KPI cards). */
export function sparkline(values, { width = 130, height = 32, color = 'currentColor', area = false, highlightFrom = -1, zeroBase = false } = {}) {
  const finite = values.filter(Number.isFinite);
  if (finite.length < 2) return `<svg class="spark" viewBox="0 0 ${width} ${height}"></svg>`;
  const min = zeroBase ? 0 : Math.min(...finite);
  const max = Math.max(...finite);
  const pad = 3;
  const x = (i) => pad + (i / (values.length - 1)) * (width - pad * 2);
  const y = (v) => height - pad - ((v - min) / (max - min || 1)) * (height - pad * 2);
  const pts = values.map((v, i) => ({ x: x(i), y: Number.isFinite(v) ? y(v) : null }));
  const d = linePath(pts);
  const last = pts.findLast((p) => p.y !== null);
  const firstValid = pts.find((p) => p.y !== null);
  const areaPath = area ? `<path d="${d}L${last.x},${height}L${firstValid.x},${height}Z" fill="${color}" opacity=".1"/>` : '';
  const band = highlightFrom >= 0
    ? `<rect x="${x(highlightFrom)}" y="0" width="${width - x(highlightFrom)}" height="${height}" fill="${color}" opacity=".08" rx="3"/>`
    : '';
  return `<svg class="spark" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">${band}${areaPath}` +
    `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` +
    // Round-capped zero-length stroke = a dot that stays round when the SVG is stretched.
    `<path d="M${last.x},${last.y}h0" stroke="${color}" stroke-width="5" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>`;
}
