# 0006. Open a demo workbook on first visit, and cache reports by file content

- **Status:** Accepted, implemented in `backend/src/domain/reportCache.ts`, `routes/pipeline.ts`, `src/store/useApp.ts`
- **Date:** 2026-12-08
- **Spec:** [04-dashboard-ux](../specs/04-dashboard-ux.md#demo-workbook)

## Context

The app is a portfolio piece. A visitor who lands on an empty drop zone has to find a spreadsheet before seeing anything, and most leave first. The old sample (15 rows, months stored as text) also exercised only some of the features: no title rows, no totals row, no real date cells, no second sheet, no missing values.

Opening a demo on every visit has a cost. Each report is a full agent run (up to 8 tool calls, about 30 s, paid model tokens), and with a limit of 10 analyses per IP per hour, a visitor who refreshes a few times would lock themselves out.

## Decision

1. **A generated demo workbook,** `public/sample-sales-2025-2026.xlsx`, built by `backend/scripts/make-demo-workbook.ts` (seeded, so it's reproducible). It is fictional data shaped to show every feature, and `analysis/demo.test.ts` pins what it must contain.
2. **The frontend opens it on first load,** unless the tab already has an analysis (restored) or the user pressed **Clear** in this tab. The top bar offers **Upload your Excel**, **Sample file** (download) and **Clear**. Demo sessions stay out of Recent.
3. **Reports are cached by `sha256(file) + sheet`,** in memory, 50 entries, 24 h. A cache hit replays the same `step`, `chart` and `report` events instantly, without a model call. Fallback reports are never cached.
4. **Replays don't count against the rate limit.** The limiter runs after the upload is parsed, and only on a cache miss.
5. **Optional warm-up:** with `DEMO_WORKBOOK` set, the server analyses that file at startup, so even the first visitor gets the report instantly.

## Consequences

- The demo costs one model run per server restart (or per 24 h), not one per visit.
- Anyone uploading a byte-identical file gets the same report. The cache holds only reports and tool results (≤ 50 rows each), never the workbook, and no user identity. It applies to user uploads too, so re-analysing an unchanged file is free.
- Chat on the demo still calls the model and is still rate-limited.
- Each visit still creates a session holding the demo's rows (≈ 450 rows); the session store's cap of 200 bounds that.

## Alternatives considered

- **Pre-rendered static report in the frontend:** no backend cost, but chat wouldn't work, and the report would go stale whenever prompts or tools change.
- **Persisting the cache to disk:** survives restarts, but writing user-derived results to disk breaks ADR 0005. Warm-up covers the demo.
- **Skipping the limiter for the demo by file name:** trivially abused by renaming any file.
