# Plan: Service Usage Morning Dashboard

## Goal

An operations lead has 30 days of usage data for 8 services and about ten minutes each morning. We are building the first page they open. Within a few seconds it should answer three questions:

1. Is anything broken or getting worse?
2. Where is the money going?
3. Can I trust these numbers?

Timebox: about 1 hour. Build the core first, then add stretch goals in priority order. Stop at the timebox and write down where we stopped.

---

## What the data looks like

`service-usage.json` is a flat array of 241 rows:

```json
{"date":"2026-10-01","service":"auth-api","region":"ap-south-1","requests":179502,"errors":263,"p95_ms":89,"cost_usd":39.13}
```

- 30 days, 2026-10-01 to 2026-10-30
- 8 services: auth-api, payments-api, search, notifications, reports, media-resize, web-gateway, ledger
- Each service runs in one region
- We expect 240 rows (30 × 8) and have 241

### Rough edges found during profiling

| # | Issue | Evidence | Planned handling |
|---|-------|----------|------------------|
| 1 | Exact duplicate row | `payments-api` on 2026-10-12 appears twice with identical values | Remove exact duplicates, keyed on (date, service) plus identical payload |
| 2 | Mislabeled service name | `Payments-API` on 2026-10-19 (588k requests, p95 46ms, $147). `web-gateway` has no row that day, and these values match web-gateway (about 580–620k requests, p95 about 45ms, about $146). The real `payments-api` row for that day also exists. | Lowercase and trim all service names. Reassign this row to `web-gateway` and flag it. See Decisions. |
| 3 | Negative cost | `search` on 2026-10-09 has `cost_usd: -130.28`. Neighbouring days are about $125–135. | Treat it as a sign error, use 130.28, and flag it. See Decisions. |
| 4 | Missing latency | `p95_ms: null` for `media-resize` on 10-05 and `auth-api` on 10-15 | Keep the row, because requests, errors and cost are still valid. Leave it out of latency stats and never treat it as 0. |
| 5 | Mixed number types | `cost_usd` is sometimes an int | Convert with `Number()`. This does no harm. |
| 6 | Weekly seasonality (not a bug) | Weekend traffic drops sharply (for example search on Sat 10-10 had 141k requests vs about 260k on weekdays) | Compare week-over-week, never day-over-day, so weekends don't cause false alarms. |

**The real signal:** `search` starts degrading around 2026-10-21. Its p95 climbs steadily from about 250ms to about 1,390ms by Oct 30, and its error rate goes from about 0.6% to about 3.6%. Cost stays flat. The page should show this without being asked.

Every cleaning action is recorded in a `dataIssues` list. The API returns that list and the page shows it, so the ops lead knows what was changed. The original JSON file is never modified.

---

## Recommended stack

| Layer | Choice | Why |
|-------|--------|-----|
| Runtime | **Node 26** (current LTS) | One language for the API and the UI. The core modules run unchanged on the server and in the browser. |
| API | **Express 5** | Small, familiar to every reviewer, and serves the static UI from the same process |
| UI | **Plain HTML + CSS + vanilla JS** (ES modules) with hand-drawn **inline SVG sparklines** | No build step and no framework overhead in a 1-hour build. One page doesn't need React. |
| Tests | **`node:test`** (built in) | No extra dependency. `npm test` runs it. |
| Language | Plain JS with JSDoc types | No compile step to slow the hour down |

**One command:** `npm install && npm start`, then open http://localhost:3000. A `npm run dev` with `node --watch` is a nice extra.


---

## Architecture

```
.
├── data/service-usage.json     # raw data, never modified
├── src/
│   ├── load.js                 # read + clean → { rows, issues }
│   ├── metrics.js              # pure functions: summaries, trends, flags
│   └── server.js               # Express app + routes
├── public/
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── test/
│   ├── load.test.js            # one test per rough edge
│   └── metrics.test.js         # error-rate math, WoW comparison, flagging
├── package.json
├── README.md
└── plan.md
```

The data is loaded and cleaned once at startup and kept in memory. 241 rows doesn't need a database.

### API

| Endpoint | Returns |
|----------|---------|
| `GET /api/services` | List of the normalized service names |
| `GET /api/summary?service=&from=&to=` | Headline numbers plus a per-service table with trend data |
| `GET /api/usage?service=&from=&to=` | Cleaned daily rows, for charts |
| `GET /api/data-issues` | What the cleaning step changed and why |
| `GET /api/health` | `{ ok: true }` |

Query params are validated. An unknown service or a bad date returns 400 with a clear message.

---

## The page (top to bottom, in reading order)

1. **Attention banner**: services the system flagged, written as a plain sentence, for example: "search: p95 latency 4.4× higher than the previous week, error rate 4.3× higher (since Oct 21)." If nothing is flagged, it says "All clear."
2. **Headline numbers (3 cards), comparing the last 7 days with the previous 7 days:**
   - **Error rate**: total errors ÷ total requests, with the change from the previous week
   - **Worst p95 latency**: the service with the highest p95 and how much it changed
   - **Spend**: total cost over the period plus cost per 1k requests, with the change from the previous week
3. **Service table**: one row per service with requests, error rate, p95, cost, and a 30-day sparkline. It is sorted by severity by default and the columns can be sorted.
4. **Filters** across the top: service dropdown (core), date range (stretch), and a text search over services and regions (stretch).
5. **Data notes** (collapsible): the `dataIssues` list.

"Today" is the latest date in the dataset (2026-10-30), not the real calendar date. Otherwise every window would be empty.

---

## Best practices we will follow

**Correct metric math**
- Error rate = `sum(errors) / sum(requests)`. Never average the daily rates, because that gives quiet weekend days too much weight.
- p95 values cannot be added up or averaged in a mathematically sound way. We will show the **median of the daily p95** for a window and label it honestly. Null days are skipped.
- Week-over-week comparisons absorb the weekend pattern.

**Anomaly detection (stretch, kept simple and easy to explain)**
- Flag a service if, compared with the previous 7 days, its p95 or error rate in the last 7 days rose by more than 50%, **or** its last 3 days are all more than 2× the median of its first 3 weeks.
- Show the rule in the UI so the flag is not a black box.

**Code**
- Cleaning and metrics are pure functions with no I/O. That makes them easy to test and lets Express stay thin.
- The raw file is never changed. Every fix is recorded and shown to the user.
- No secrets, no `.env` needed, and a `.gitignore` for `node_modules`.
- Small, focused commits, so the history shows how the work progressed.

**UX**
- Numbers are formatted for humans (`1.2M`, `$4,312`, `0.42%`).
- Colour is never the only signal: arrows and text show direction too.
- Loading, empty and error states exist.
- The layout works on a laptop screen without horizontal scrolling.

---

## Build order (timeboxed)

| Time | Step | Done when |
|------|------|-----------|
| 0–10 min | Scaffold: `package.json`, Express, static serving, git init | `npm start` serves a blank page |
| 10–25 min | `load.js` cleaning + `issues` list, plus tests for each rough edge | `npm test` passes |
| 25–35 min | `metrics.js` + `/api/summary`, `/api/usage`, `/api/services` | curl returns sensible JSON |
| 35–50 min | Page: headline cards, service table, service filter | **Core complete** |
| 50–55 min | Stretch: attention banner (auto-flag search) | Banner shows search |
| 55–60 min | README: run instructions, data issues + decisions, what was skipped, where we stopped | Pushed to public repo |
| If time remains | Date range filter, search box, sparklines, sortable columns | — |

Priority if time runs short: **core, then the data-handling tests, then the attention banner, then the README**. The README is required, so it is never skipped. The date range filter and search come last.

---

## README contents (deliverable)

- One-command run instructions
- What the page shows and why these numbers (which decision each one supports)
- **Data issues found and what we did about each** (the table above)
- Assumptions and trade-offs (p95 handling, the window choice, treating "today" as the last date in the data)
- What was skipped or left unfinished, and where we stopped

---

## Decisions

1. **Mislabeled `Payments-API` row (10-19):** reassigned to `web-gateway`. The values match web-gateway's profile and web-gateway is missing that day. Merging it into payments-api would have made payments-api look about 6× busier that day.
2. **Negative cost:** treated as a sign error and counted as positive, because its absolute value fits the neighbouring days. The change is flagged in the data notes.
3. **Stack:** Node 26 (current LTS) + Express 5 + vanilla JS, with no build step.
4. **Hosting:** run locally with `npm start` (real API). A GitHub Pages build runs the same cleaning and metrics modules in the browser, so the page is public without a server.
