# 0005. Workbook data stays server-side, in memory, with a TTL

- **Status:** Accepted. Phase 1 is implemented in `backend/src/domain/sessions.ts` (sessions hold parsed sheets and typed rows).
- **Date:** 2026-12-08

## Context

Sessions were a `Map` that only grew: every upload added an entry and nothing removed one. Chat history was unbounded too. Agent tools (ADR 0002) need the parsed rows on the server for the whole conversation. Users upload business data (financials in our own sample) and reasonably expect it not to be kept.

## Decision

1. **Memory only.** Files are parsed from the upload buffer and never written to disk.
2. **TTL of 1 hour since last use**, at most 200 sessions (oldest evicted, since each now holds rows), and at most 40 messages per session. One request at a time per session (`409` otherwise). `DELETE /api/sessions/:id` drops a session immediately.
3. **The model never sees whole sheets.** It sees the profile and tool results capped at 50 rows (ADR 0002).
4. **Disclose it.** The UI states that statistics and questions are sent to Google Gemini and that files aren't stored.
5. **Phase 2 (when needed):** move sessions behind a `SessionStore` interface with a Redis implementation, to allow more than one backend instance and survive restarts. The rows themselves stay in memory per instance (sticky sessions) or are re-parsed from a short-lived object-store copy. That decision gets its own ADR.

## Consequences

- Restarting the backend drops all sessions, and the UI must handle `404 Session expired` (it does).
- One instance only, for now.
- Memory per session is about the size of the parsed sheet. The 5 MB upload limit bounds it.

## Alternatives considered

- **Persist uploads (S3 + Postgres) for history and sharing.** That's a product feature, not a requirement yet, and it brings retention and consent obligations.
- **Client-side parsing (SheetJS in the browser), with only the profile sent.** It's attractive for privacy, but agent tools need the rows next to the model loop. Reconsider if privacy becomes the main selling point.
