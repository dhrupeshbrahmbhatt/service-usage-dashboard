# Service Health: a morning brief

The first page an operations lead opens each morning. It covers 30 days of usage for 8 services and answers three questions in under a minute:

1. **Is anything broken or getting worse?** The page flags regressions on its own and says when each one started.
2. **Where is the money going?** Weekly spend, the change from the previous week, cost per 1k requests, and the biggest spender.
3. **Can I trust these numbers?** Every fix made to the raw data is listed in **Data notes**.

**Live demo:** https://dhrupeshbrahmbhatt.github.io/service-usage-dashboard/

## Run it

Requires **Node 26** (current LTS; see `.nvmrc`).

```bash
npm install && npm start
# open http://localhost:3000
```

| Command | What it does |
|---|---|
| `npm start` | API + page on port 3000 (`PORT` to change) |
| `npm run dev` | Same, restarting on file changes |
| `npm test` | Runs the test suite (`node:test`, no extra dependencies) |
| `npm run build` | Static build into `dist/` (what GitHub Pages serves) |
| `npm run preview` | Build, then serve `dist/` on port 4173 |

## What's on the page

| Section | Why it's there |
|---|---|
| **One-sentence brief** | The whole state in one line, e.g. *"1 service needs attention. search is getting worse since Oct 21…"* |
| **Attention cards** | Services that crossed a threshold, with the metric, the before/after values and a chart marking when the problem started |
| **Three headline numbers** | **Error rate** (is reliability slipping?), **biggest p95 latency jump** (which service is getting slower?), **weekly spend** (is cost tracking traffic?). Each is compared with the previous week. |
| **Daily trends** | Requests, error rate, p95 and cost per day. Flagged services are highlighted against a muted background of the others. |
| **Services table** | Every service, sortable, with week-over-week changes and a p95 sparkline. Click a row to focus on that service. |

**Filters:** service, date range (7D / 14D / 30D presets or custom dates), and search by service or region (press `/` to focus). The filters are kept in the URL, so you can share a view.

## Data issues found, and what I did about each

The raw file has 241 rows; 30 days × 8 services should be 240. After cleaning there are exactly 240 and no gaps.

| Issue | Evidence | Handling |
|---|---|---|
| **Exact duplicate** | `payments-api` on 2026-10-12 appears twice with identical values | Removed the copy |
| **Mislabeled service** | A second row named `Payments-API` on 2026-10-19 (588k requests, 46 ms p95, $147). `web-gateway` has no row that day, and those values match it (~600k requests, ~45 ms). Real `payments-api` traffic is ~90k/day. | Names are normalized (trimmed, lowercased). When two rows collide, the one that fits the service's usual volume is kept, and the other is **reassigned to the service missing that day** if its volume matches that service (within 1.5×). If nothing matches, it's dropped. |
| **Negative cost** | `search` on 2026-10-09: `-130.28`; neighbouring days are $125–135 | Treated as a sign error and counted as `130.28` |
| **Missing latency** | `p95_ms: null` for `media-resize` (10-05) and `auth-api` (10-15) | Row kept for traffic and cost; skipped in latency stats, **never treated as 0** |
| **Mixed number types** | `cost_usd` is sometimes an integer | Converted to numbers |
| **Weekly seasonality** (not a bug) | Weekend traffic drops to ~40–60% of weekdays | All trends compare **the last 7 days with the 7 before**, so weekends never cause false alarms |

The cleaner also handles problems that aren't in this file but are cheap to guard against: invalid dates, missing services, negative counts, `errors > requests`, and missing cost. Each is logged too.

The raw file is never modified. Every change is returned by `GET /api/data-issues` and shown in the **Data notes** panel.

## How the numbers are computed

- **Error rate = total errors ÷ total requests** for the period. Averaging daily rates would give quiet weekend days too much weight.
- **p95 for a period = median of the daily p95 values.** Percentiles can't be added up or averaged in a sound way, so this is labelled as daily p95, and missing days are skipped.
- **"Today" is the last date in the data** (2026-10-30), not the calendar date.
- **Flagging rule** (shown on the page too): compared with the previous 7 days, p95 or error rate up **≥ 50%** (warning) or **≥ 2×** (critical), or cost up **≥ 25% / 50%**.
- **Start date** ("since Oct 21"): the earliest day from which the metric stayed at **≥ 1.5× its baseline** through the end date. The baseline is the median of the days before the two comparison weeks.

On this data, only **search** is flagged. Its p95 rises from ~250 ms to ~1,400 ms and its error rate from ~0.6% to ~3.6%, starting around Oct 21, while its traffic and cost stay flat. That pattern points to a code or dependency problem, not a load problem.

## Architecture

```
data/service-usage.json   raw data, never modified
src/core/clean.js         pure: raw rows → { rows, issues }
src/core/metrics.js       pure: aggregates, week-over-week changes, flags, dashboard model
src/server.js             Express 5: JSON API + static page
public/                   page: vanilla JS, hand-written SVG charts, no build step
scripts/build-static.js   copies public/ + src/core/ into dist/ for GitHub Pages
test/                     node:test suites for cleaning, metrics and the API
```

`src/core` has no I/O. That makes it easy to test, and it means **the same code runs on the server and in the browser**. Locally the page calls the API. The GitHub Pages build has no server, so it flips a `<meta name="data-mode">` flag, loads the raw JSON and runs `src/core` in the browser. Both modes go through the same cleaning and metrics code.

### API

| Endpoint | Returns |
|---|---|
| `GET /api/summary?service=&from=&to=` | The full dashboard model: headline numbers, alerts, per-service stats and series, daily totals |
| `GET /api/usage?service=&from=&to=` | Clean daily rows |
| `GET /api/services` | Service names and regions |
| `GET /api/data-issues` | Everything the cleaner changed, and why |
| `GET /api/health` | `{ ok, rows }` |

`service` is case-insensitive. An unknown service, a malformed date or `from > to` returns **400** with a message.

## Tests

`npm test` runs 28 tests:

- **Cleaning (`test/clean.test.js`):** one test per rough edge (duplicates, name normalization, mislabeled-row reassignment, unresolvable conflicts, negative cost, null p95, type coercion, invalid rows, gap reporting), plus an end-to-end check that the real file cleans to exactly 240 unique rows with web-gateway's 10-19 row restored.
- **Metrics (`test/metrics.test.js`):** error rate is a ratio of sums; p95 skips nulls; steady data raises no flags; regressions get the right severity and start date; weekend-shaped traffic does not trigger flags; on the real data only `search` is flagged.
- **API (`test/server.test.js`):** endpoints, filtering, and 400s for bad input.

CI runs the tests on every push, and GitHub Pages deploys only if they pass (`.github/workflows/pages.yml`).

## Stack

Node 26 LTS · Express 5 (the only runtime dependency) · vanilla ES modules · hand-written SVG charts · `node:test` · GitHub Actions + Pages. Fonts: IBM Plex Sans and IBM Plex Mono (Google Fonts).

The page has no front-end framework, chart library or bundler. For a single page that loads instantly, that's less to install and less to break.

## Trade-offs and what I'd do next

- **Thresholds are fixed** (50% / 2×). With more history I'd learn a baseline for each service, e.g. a z-score against the same weekday.
- **The reassignment rule is conservative:** it fires only when exactly one service is missing that day and the volume fits. Anything ambiguous is dropped and logged rather than guessed.
- **Data is loaded once at startup.** That's fine for a static 241-row file. A live feed would need a store and a refresh path.
- **Next:** per-region breakdown (each service currently runs in one region), cost anomaly detection normalized by traffic, and a "what changed since yesterday" diff.
