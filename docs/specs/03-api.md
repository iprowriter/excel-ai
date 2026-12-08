# 03. API

- **Status:** Done. v1 is removed, and the frontend uses v2. Tests: `backend/src/app.test.ts`.
- **ADRs:** [0003](../adr/0003-structured-report-output.md), [0004](../adr/0004-stream-agent-progress-sse.md), [0005](../adr/0005-session-and-data-handling.md)

## v1 (removed)

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| GET | `/api/health` | none | `{ ok: true }` |
| POST | `/api/sheet/upload` | multipart `file` | `UploadResponse` (profile + markdown report) |
| POST | `/api/ai/chat` | `{ sessionId, message }` | `{ reply, suggestions }` |

Errors are always `{ error: string }`: 400 for bad input or file, 404 for an expired session, 500 otherwise.

## v2

| Method | Path | Body | Response |
| --- | --- | --- | --- |
| POST | `/api/analyses` | multipart `file`, optional `sheet`, optional `restore` | SSE stream (report mode) |
| GET | `/api/sessions/:id` | none | `{ fileName, sheets, profile, report, messages, suggestions }`, so a page refresh can restore state |
| POST | `/api/sessions/:id/messages` | `{ message }` | SSE stream (chat mode) |
| POST | `/api/sessions/:id/sheet` | `{ sheet, live? }` | SSE stream: analyse another sheet, or re-run the active one (keeping the chat). `live: true` skips recordings and the cache |
| DELETE | `/api/sessions/:id` | none | 204: drop data now |

### Events

Each event is `event: <type>\ndata: <json>\n\n`.

| Type | Data | When |
| --- | --- | --- |
| `session` | `{ sessionId, fileName, sheets }` | first, as soon as parsing succeeds |
| `profile` | `SheetProfile & { quality }` | right after `session`, before any model call |
| `step` | `{ id, tool, label, state: "start"\|"end", summary?, ms? }` | per tool call |
| `chart` | `ChartSpec` | when the agent proposes one |
| `token` | `{ text }` | chat-mode reply deltas |
| `report` | `Report` | end of report mode |
| `suggestions` | `string[]` | after `report` (starter questions) and at the end of chat mode (follow-ups) |
| `error` | `{ error, recoverable }` | any failure after headers are sent |
| `done` | `{ ms, toolCalls, recorded? }` | always last; `recorded: true` when a chat answer was replayed (ADR 0007) |

Recorded runs and cached reports send the same events as a live run. A recorded report carries `recorded: { model, recordedAt }`.

`label` is for people, e.g. `"Revenue by Product"`, never `aggregate({"groupBy":...})`.

### Report schema

Defined with zod in `backend/src/agent/report.ts` and mirrored in `src/types.ts`. Shape in [ADR 0003](../adr/0003-structured-report-output.md).

### ChartSpec

```ts
ChartSpec = {
  id: string
  type: "line" | "bar" | "stacked-bar" | "scatter"
  title: string                 // the question it answers: "Which product drives profit?"
  source: string                // tool result id
  sourceLabel: string           // "Net Profit by Product"
  x: string; y: string[]        // with propose_chart's `series`, y becomes the series names (data is pivoted)
  format: "number" | "currency" | "percent"
  data: TypedRow[]              // copied from the source result, so the client needs nothing else
}
```

Chat sources aren't a separate event: the client derives them from the successful `step` events, and `GET /api/sessions/:id` returns them on each message.

No pie charts: bars compare categories more legibly, and the agent can't pick a pie.

## Limits

| | Value |
| --- | --- |
| Upload size | 5 MB |
| Chat message | 2,000 chars |
| JSON body | 100 KB |
| Rate limit | 10 analyses and 60 messages per IP per hour (`express-rate-limit`). Analyses replayed from the report cache don't count (ADR 0006), and neither do restores |
| Restore | `restore` is JSON `{ sheet?, report, messages, suggestions }` saved by the browser for a recent upload (ADR 0008). If it's valid and has a report, the server rebuilds the session from it and streams `session`, `profile`, `report`, `suggestions` and `done` without calling the model. If it's invalid, the field is ignored |
| Report cache | 50 reports, 24 h, keyed by file hash + sheet |
| Recorded runs | `backend/demo/*.json`, matched by file hash + sheet, never expire; free, paced over ~3 s (ADR 0007) |
| Session TTL | 1 h idle |

## Acceptance criteria

- [x] `profile` event arrives within 1 s of upload for the sample (it's sent before any model call; profiling takes about 10 ms)
- [x] A model failure yields an `error` event, a fallback report, then `done`, and the UI keeps the profile
- [x] `GET /api/sessions/:id` restores the dashboard after a refresh
- [x] `DELETE` removes rows and history immediately
- [x] Rate limit returns 429 with `{ error }`
- [x] v1 endpoints removed after the frontend moved to v2
