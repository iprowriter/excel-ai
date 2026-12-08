# AGENTS.md

Guidance for coding agents (and humans) working in this repo. Read this first, then the spec for the area you touch.

## What this is

Spreadsheet Analyst AI: upload an `.xlsx` and get exact statistics, data-quality checks, and a report written by a tool-calling analyst agent. Then ask the agent questions; it answers by running calculations on the rows.

| Path | Stack | Role |
| --- | --- | --- |
| `src/` | React 19, Vite, Zustand, Recharts, react-markdown | Dashboard, live agent steps, chat |
| `backend/` | Express 5, SheetJS (`xlsx`), LangChain + Gemini, zod | Parsing, profiling, agent, SSE API, sessions |
| `docs/adr/` | Markdown | Why things are the way they are |
| `docs/specs/` | Markdown | What to build, with acceptance criteria |

## Commands

Run all of these before you say a change is done:

```bash
npm run lint                                # root: lints src/ and backend/
npm run typecheck && npm test               # root: frontend tsc + Vitest (jsdom)
cd backend && npm run typecheck && npm test # backend tsc + Vitest
```

Dev servers: `cd backend && npm run dev` (port 4000) and `npm run dev` at the root (port 5173). The backend needs `GOOGLE_API_KEY` in `backend/.env` for reports and chat (see `.env.example`). Without it, files are still profiled and the UI shows a fallback report. Never commit `.env`.

## Backend map

```
backend/src/
  server.ts               reads env, starts createApp()
  app.ts                  createApp(deps): CORS, rate limits, routes, error handler. Tests inject fake models here.
  analysis/
    parse.ts              workbook → tables: header detection, merged cells, totals rows, sheet choice
    profile.ts            column typing, number parsing (%, currency, "(350)"), statistics, typed rows
    quality.ts            derived columns (Revenue = Units × Price), dependencies, missing, constant
  agent/
    tools.ts              the 6 deterministic tools + zod schemas (Gemini-safe) + Toolbox
    loop.ts               the tool-calling loop: budget, timeout, abort, streaming tokens
    run.ts                generateReport / answerQuestion / suggestFollowUps
    report.ts             report schema, KPI evidence check, fallback report
    prompts.ts            every prompt lives here
    model.ts              Gemini models (with and without tools) behind a small interface
  routes/                 analyses.ts, sessions.ts, pipeline.ts (shared streaming flow)
  http/                   sse.ts (event stream), errors.ts (multer, JSON errors)
  domain/sessions.ts      in-memory SessionStore with TTL
  domain/reportCache.ts   reports keyed by file hash + sheet; replays skip the model and the rate limit (ADR 0006)
  domain/recordings.ts    recorded demo runs from backend/demo/*.json, replayed for the exact file (ADR 0007)
  domain/restore.ts       validates the saved report + chat a browser sends to rebuild an expired session (ADR 0008)
  agent/record.ts         recordWorkbook(): runs the agent on every sheet and returns a recording
  test/helpers.ts         scripted fake model, SSE parser, workbook builder, sample loader
  types.ts                API types, mirrored byte-for-byte in src/types.ts
backend/scripts/make-demo-workbook.ts   generates the demo workbook (seeded)
backend/scripts/record-demo.ts          records the demo run (needs GOOGLE_API_KEY) → backend/demo/
scripts/screenshots.mjs                 captures docs/screenshots/ from a running app (npm run screenshots)
```

## Frontend map

```
src/
  api/        client.ts (fetch + SSE reader), sse.ts (incremental parser)
  store/      reducers.ts (pure event → state), useApp.ts (Zustand actions, persistence)
  components/ TopBar, EmptyState, Rail, RecentUploads, Report, ChartCard, Working, Assistant, AgentSteps
  lib/        recentStore.ts (recent uploads in IndexedDB, ADR 0008), format.ts (numbers, percents, changes), charts.ts (repairs charts split by their own x axis)
  test/       setup.ts, fixtures.ts
```

## Rules

1. **The model never does arithmetic.** Every number shown comes from `analysis/` or a tool result. Report KPIs whose value isn't in a cited result are dropped by the server (`checkKpis`). See ADR 0001 and ADR 0003.
2. **Raw rows don't go into prompts.** The model sees the profile and tool results capped at 50 rows. See ADR 0002 and ADR 0005.
3. **Prompts live in `agent/prompts.ts`.**
4. **`src/types.ts` mirrors `backend/src/types.ts`** (everything after line 1). `types.sync.test.ts` fails if they drift.
5. **Errors:** before a stream starts, throw `HttpError` or `WorkbookError` and you get `{ error }` JSON. After it starts, send an `error` event and always finish with `done`.
6. **Tool schemas stay Gemini-safe:** no unions, nullable, `$ref` or `const`. `tools.test.ts` enforces this.
7. **New analysis or agent behaviour needs tests.** Agent tests use `scriptedModels()`, never the network. `backend/src/test/fixtures/financial_analysis_2026.xlsx` is the small realistic fixture. The demo workbook (`public/sample-sales-2025-2026.xlsx`) is generated by `npm run make:demo`, and `analysis/demo.test.ts` pins every feature it must show: change the generator and the test together.
8. **The frontend calls the API only through `src/api/client.ts`.** State changes go through the pure functions in `store/reducers.ts`.
9. No `any` (ESLint enforces it). Use `unknown` and narrow.

## Making changes

- A behaviour or architecture change gets an ADR (`docs/adr/NNNN-title.md`, copy `template.md`). Supersede old ADRs; don't delete them.
- Update the spec's **Status** line and tick its acceptance criteria in the same change.
- Keep commits small. Don't reformat files you aren't changing.

## Gotchas

- The sample has blank separator rows. Row numbers in issues and tools are spreadsheet rows (row 20 exists).
- Numbers are often stored as text (the sample's `Profit Margin`). Use `parseNumber()` / `toNumber()`, never `typeof v === "number"` on raw cells.
- Gemini's thought signatures live in `additional_kwargs`. `loop.ts` keeps them when it replays AI messages; don't rebuild messages without them.
- LangChain drops streamed tool calls without an id. `toolCallsOf()` in `loop.ts` rebuilds them.
- SheetJS returns date cells as *local* midnight. Use `calendarDate()`/`toDate()`, never `toISOString()`, or dates shift a day east of UTC.
- **Re-record the demo** (`npm run record:demo`) after changing prompts, tools, the report schema or the demo workbook. Only workbook changes fail a test (`demo.recording.test.ts`); the rest is on you. Then refresh the README images with `npm run screenshots`.
- The frontend opens the demo on first load (`useApp.start()`). Tests that want the upload screen set `sessionStorage.demoCleared`.
- Recent uploads live in IndexedDB (file + saved report and chat), not on the server. jsdom has no IndexedDB, so app tests use the in-memory store; `recentStore.test.ts` covers IndexedDB with `fake-indexeddb`. Clear `recentStore` in `beforeEach`.
- Sessions are in memory: a restart drops them, and you can run only one backend instance (ADR 0005).
- jsdom has no `ResizeObserver`; `src/test/setup.ts` stubs it for Recharts.
