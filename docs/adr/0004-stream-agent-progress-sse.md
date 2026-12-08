# 0004. Stream agent progress and answers over Server-Sent Events

- **Status:** Accepted, implemented in `backend/src/http/sse.ts`, `src/api/`
- **Date:** 2026-12-08
- **Spec:** [03-api](../specs/03-api.md#events)

## Context

The upload request blocks until the report is ready, while the UI cycles through fake loading messages ("Mapping relationships in the data…") unrelated to what the server is doing. The chat handler had a "STREAMING RESPONSE" comment but buffered the whole reply. With an agent making several calls (ADR 0002), the wait gets longer, and fake progress becomes misleading.

## Decision

- Long-running endpoints (`POST /api/analyses` and `POST /api/sessions/:id/messages`) respond with `text/event-stream`.
- Event types: `profile`, `step` (tool call started or finished, with a human label such as "Revenue by Region"), `chart`, `report`, `token` (chat text delta), `suggestions`, `done`, `error`.
- The frontend reads the stream with `fetch` and a `ReadableStream` reader, not `EventSource`, because we POST a body and a file.
- The loading screen shows the real steps. The profile renders as soon as it arrives, before the model finishes.

## Consequences

- Users see something useful within about 1 second (the profile and charts from code), and the report fills in afterwards.
- Proxies must not buffer the stream: set `Cache-Control: no-cache` and `X-Accel-Buffering: no`, and check the hosting platform.
- Error handling moves into the stream (an `error` event) after headers are sent. The JSON error handler only covers failures before the stream starts.

## Alternatives considered

- **Polling a job id.** It's simpler to host, but adds latency and needs a job store.
- **WebSockets.** They're bidirectional, but we don't need that, and they're heavier to host.
