# 0008. Keep recent uploads in the browser, and rebuild expired sessions from them

- **Status:** Accepted, implemented
- **Date:** 2026-12-08

## Context

The original app listed recent files by name. The rebuild kept a Recent list, but each entry was only a server session id in `localStorage`. Sessions live in memory for an hour (ADR 0005), so an entry broke after an hour or a server restart and was then deleted. In practice Recent was empty whenever someone came back to it, and it sat at the bottom of the left rail where nobody saw it.

People expect Recent to mean "the files I worked on", not "sessions that happen to be alive". The server deliberately doesn't keep workbooks (ADR 0005), so it can't be the place that remembers them.

## Decision

The browser keeps recent uploads in IndexedDB (`src/lib/recentStore.ts`). For each one it stores:

- the file itself (at most 5 MB, the upload limit);
- the last session id;
- the last report, finished chat messages and suggestions, plus the sheet they belong to.

The demo workbook is never listed. The list keeps the 8 newest files, keyed by a SHA-256 of the content (re-uploading the same file updates its entry).

Opening a recent file:

1. If its session is still alive, the app loads it (`GET /api/sessions/:id`).
2. If the session has expired (404), the app uploads the saved file again with a `restore` form field holding the saved report and chat. `POST /api/analyses` validates that field strictly (`domain/restore.ts`: zod, size caps). When it's valid, the server rebuilds the session from it without calling the model and without counting against the rate limit. When it's invalid or has no report, the file is analysed as usual.

The same recovery runs when a reload finds the tab's session expired, and when a question gets a 404 (the app rebuilds the session and asks again).

**Clear** still deletes the server session, but the file stays in this browser's Recent. Each entry has a remove button, and the menu has **Clear history**. Recent appears as a top-bar menu while a file is open, and as a list under the drop zone on the upload screen.

## Consequences

- Recent works across server restarts and after any amount of time, at the cost of a few MB of the user's browser storage.
- The server trusts a client-supplied report for that client's own session. A tampered report can only mislead the person who tampered with it. KPI evidence isn't re-checked on restore, because the tool results it cites aren't stored.
- A restored session's chat history is what the browser saved; a reply still streaming when the page closed is lost.
- If IndexedDB is unavailable (some private modes), Recent quietly falls back to memory for the life of the page, and everything else works.

## Alternatives considered

- **Persist sessions on the server** (Redis or disk): it would break the promise that workbooks aren't stored (ADR 0005), and it needs infrastructure the demo doesn't have.
- **Store only file names, as the original did:** a list you can't open is worse than none.
- **Re-analyse the saved file on every reopen:** it's simple, but each reopen costs a model run, waits about 30 s, loses the chat and can hit the rate limit.
