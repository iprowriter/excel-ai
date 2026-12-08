# Spreadsheet Analyst AI

**An AI analyst for Excel that does the maths in code, not in the model.** Drop in a workbook and within seconds you get exact statistics and data-quality checks. Then a Gemini agent explores the rows with real calculations and writes a report where every headline number traces back to a calculation it ran. Ask it follow-up questions and it answers the same way.

![The dashboard: headline, KPIs with their sources, agent-chosen charts, column profile with detected formulas, and the assistant with starter questions](docs/screenshots/dashboard.png)

LLMs are good at deciding *what* to look at and explaining *why* it matters, and unreliable at arithmetic. So the work is split:

- **Code** parses the workbook, types every column, computes statistics the way Excel does, and finds quality problems: numbers stored as text, columns that are formulas of other columns (and the rows that break the formula), columns that can't be told apart, and missing or constant data.
- **The agent** decides what to calculate. It calls six deterministic tools (`aggregate`, `time_series`, `correlate`, `find_outliers`, `get_rows`, `propose_chart`) over all the rows, then writes the report.
- **The server checks the report** before you see it. Every KPI must match a number in a tool result it cites, or it's dropped.

## What it looks like

<table>
<tr>
<td width="62%"><img src="docs/screenshots/agent-steps.png" alt="The agent's steps streaming in while the report is written"></td>
<td width="38%"><img src="docs/screenshots/chat.png" alt="The assistant answering a question with a markdown table and a chart"></td>
</tr>
<tr>
<td><b>Live agent steps.</b> The profile appears at once; each tool call streams in over Server-Sent Events as the agent works ("Revenue by month · 23 periods").</td>
<td><b>Chat that calculates.</b> Answers come from tool calls over all the rows, with inline charts and the calculations they came from.</td>
</tr>
<tr>
<td><img src="docs/screenshots/data-quality.png" alt="Column list with types and detected formulas, and the data-quality list" width="300"></td>
<td><img src="docs/screenshots/mobile.png" alt="The dashboard on a phone" width="260"></td>
</tr>
<tr>
<td><b>Data quality, found by code.</b> Title rows and a totals row skipped, text converted, <code>Revenue = Units Sold × Unit Price</code> detected, and 6 stale Profit Margin values flagged by row.</td>
<td><b>Works on a phone.</b> The rail collapses into a "Data" panel and the assistant becomes a slide-over.</td>
</tr>
</table>

[Full-page screenshot of a report](docs/screenshots/report-full.png)

## Try it

The app opens on a demo workbook: a fictional outdoor retailer with 23 months of sales and a marketing sheet, built to exercise every feature. **Upload your Excel** analyses your own file. **Sample file** downloads the demo so you can change a cell and watch it re-run live, and **Clear** starts over. **Recent** reopens your earlier uploads with their report and chat, even days later.

The demo report is a **replay of a recorded run** of the real agent, so it loads in about 3 seconds instead of 30, and the page says so. **Run it live** re-runs it with Gemini. The three starter questions are recorded too; anything you type goes to the model live.

## Engineering notes

The decisions behind these are written up as ADRs in [`docs/adr`](docs/adr):

- **Deterministic profiling** ([0001](docs/adr/0001-deterministic-profiling.md)): statistics match Excel (`VAR.S`, `QUARTILE.INC`). Raw rows never go into a prompt; the model sees the profile and tool results capped at 50 rows.
- **A hand-rolled tool loop** ([0002](docs/adr/0002-tool-calling-analyst-agent.md)) on LangChain with a call budget (8 for a report, 4 per question) and a time limit. When either runs out, the agent writes its answer from what it has.
- **A validated report** ([0003](docs/adr/0003-structured-report-output.md)): the report is JSON checked with zod, with one retry on errors and a report built from statistics alone as the last resort. KPIs without evidence are removed.
- **Streaming** ([0004](docs/adr/0004-stream-agent-progress-sse.md)): the profile, each step, charts, tokens and the report arrive as SSE over `fetch`.
- **Cost control** ([0006](docs/adr/0006-demo-workbook-and-report-cache.md), [0007](docs/adr/0007-recorded-demo-runs.md)): reports are cached by file hash, so re-uploading the same file is free and doesn't count against rate limits. The demo replays a recording checked into the repo, and a test fails if the recording no longer matches its workbook.
- **Recent uploads** ([0008](docs/adr/0008-recent-uploads-in-the-browser.md)): the browser keeps your last 8 files with their report and chat in IndexedDB. When the server session has expired, the app sends the file back with its saved analysis, and the server rebuilds the session without calling the model.
- **Resilience**: a dropped Gemini stream is retried once. The server survives the SDK's unhandled stream errors. A page reload in the middle of an analysis re-runs the report instead of leaving the page stuck.
- **Tests**: 166 backend tests (Vitest + supertest, scripted models, no network) and 82 frontend tests (Vitest + Testing Library), including record-then-replay round trips and the demo workbook's features.

```
React (src/)  ──SSE──►  Express API (backend/)
 dashboard, live         parse → profile → quality checks          (code, < 1 s)
 agent steps, chat              └► analyst agent ⇄ 6 tools over the rows (Gemini via LangChain)
                                     └► verified report + charts
```

## Quick start

```bash
# backend
cd backend
cp .env.example .env        # add GOOGLE_API_KEY
npm install
npm run dev                 # http://localhost:4000

# frontend (new terminal, repo root)
npm install
npm run dev                 # http://localhost:5173
```

The frontend calls `VITE_API_URL` (default `http://localhost:4000`). Without an API key, files are still profiled and you get a report built from the statistics.

To record the demo, or re-record it after changing prompts, tools or the workbook:

```bash
cd backend && npm run record:demo   # writes backend/demo/sample-sales-2025-2026.json; review it, then commit it
```

Without a recording, the first demo load runs the agent live (about 30 s), and later loads replay it from the in-memory cache.

## Scripts

| Where | Command | What it does |
| --- | --- | --- |
| root | `npm run dev` / `build` | Vite dev server / production build |
| root | `npm test` | Frontend tests (Vitest + Testing Library, jsdom) |
| root | `npm run lint` / `typecheck` | ESLint (covers backend too) / `tsc -b` |
| root | `npm run screenshots` | Capture the README screenshots from the running app (`APP_URL`, uses your installed Chrome) |
| backend | `npm run dev` | API with reload (`tsx watch`) |
| backend | `npm test` | Backend tests (Vitest + supertest; no network) |
| backend | `npm run typecheck` | `tsc --noEmit` |
| backend | `npm start` | Build and run `dist/server.js` |
| backend | `npm run make:demo` | Regenerate the demo workbook (`scripts/make-demo-workbook.ts`) |
| backend | `npm run record:demo` | Record the agent's run on the demo for replay (needs `GOOGLE_API_KEY`) |

## Configuration (backend/.env)

| Variable | Default | Notes |
| --- | --- | --- |
| `GOOGLE_API_KEY` | none | Needed for reports and chat. Without it, files are profiled and a statistics-only report is shown. |
| `GEMINI_MODEL` | `gemini-flash-latest` | Any Gemini chat model with function calling |
| `PORT` | `4000` | |
| `ALLOWED_ORIGINS` | any | Comma-separated CORS allow-list; set it in production |
| `DEMO_WORKBOOK` | none | A workbook to analyse at startup so its report is cached. Not needed when a recording exists |

## How it works

1. **Parse** (`analysis/parse.ts`): finds the header row (skipping title rows), unmerges cells, drops a totals row, and lists every sheet.
2. **Profile** (`analysis/profile.ts`, `quality.ts`): types each column, computes statistics, and runs the quality checks.
3. **Analyse** (`agent/`): the agent calls tools within its budget, then writes a JSON report that the server validates and checks against the tool results.
4. **Stream** (`POST /api/analyses`): profile first, then each tool step, the charts, the report and three starter questions.
5. **Chat** (`POST /api/sessions/:id/messages`): the same agent with 4 tool calls per question, streaming its answer and suggesting follow-ups.

API details are in [`docs/specs/03-api.md`](docs/specs/03-api.md) and the UI in [`docs/specs/04-dashboard-ux.md`](docs/specs/04-dashboard-ux.md). [`AGENTS.md`](AGENTS.md) is the guide for working on the code.

## Privacy

Uploads are parsed in memory and never written to disk on the server. Sessions expire after an hour of inactivity, and **Clear** removes one immediately. Recent files are kept only in your browser (IndexedDB); remove one with its ×, or all of them with **Clear history**. Finished reports (not workbooks) are cached in memory for 24 h by file hash. The model sees column statistics, tool results (at most 50 rows each) and your questions, all sent to Google's Gemini API. It never sees the whole sheet.
