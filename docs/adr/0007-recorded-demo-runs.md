# 0007. Replay a recorded run of the demo instead of calling the model

- **Status:** Accepted, implemented in `backend/src/domain/recordings.ts`, `agent/record.ts`, `routes/pipeline.ts`, `routes/sessions.ts`
- **Date:** 2026-12-08
- **Builds on:** [0006](0006-demo-workbook-and-report-cache.md)

## Context

Most people who open this project spend under two minutes on it, and a live report takes 30 seconds or more. ADR 0006's in-memory cache helps only after someone has paid for the first run, and it's lost on every restart. Visitors also tend to click a suggested question rather than type one, and each of those costs another 5–15 s of model time.

We considered "warming up" Gemini by sending the workbook ahead of time, on load or when the chat box gets focus. That doesn't help: the model keeps no memory between calls, every chat request already carries the profile and report (a few thousand tokens), and the calculations run on our server. The latency is the model thinking and making tool calls, not loading the document.

## Decision

1. **Record once, in development.** `npm run record:demo` runs the real agent on every sheet of the demo workbook, plus one more call for starter questions and a recorded answer to each starter. It writes `backend/demo/<workbook>.json` with the model name, the date and the workbook's sha256. It refuses to record a failed run.
2. **The server loads recordings at startup** and serves them for that exact file and sheet (matched by hash, so a renamed file doesn't match and an edited one runs live). They never expire, unlike the cache.
3. **Replays are paced:** the report's steps play over about 3 s and recorded answers stream over about 1.5 s, so the agent's work stays visible.
4. **Replays are labelled.** The report says "Replay of a recorded run · date · model" with a **Run it live** button (`live: true` skips recordings and the cache, is rate-limited, and doesn't overwrite anything). Recorded chat answers say "Recorded answer".
5. **Recorded runs are free:** they don't count against rate limits.
6. **Every analysis now ends with starter questions** (a `suggestions` event after `report`), live or recorded, so a visitor always has something to click.
7. **`demo.recording.test.ts` fails if a recording doesn't match its workbook** (hash, sheets, starters with answers), so the repo can't ship a report that disagrees with its data.

## Consequences

- The demo opens in about 3 s with no model call. The first three chat clicks are instant too, and only typed questions use tokens.
- Recordings go stale when prompts, tools or the workbook change. The hash test catches workbook changes; prompt and tool changes need a deliberate re-record (noted in AGENTS.md).
- Each re-record costs about 25–50 model calls (two sheets × report, starters, three answers with follow-ups).
- The recording is committed JSON (about 50–100 KB), reviewable in a PR like any other fixture.

## Alternatives considered

- **Pre-sending the document to Gemini (on load or on focus):** spends tokens and saves no time (see Context). Gemini's context caching needs prompts far larger than ours to pay off.
- **A static report bundled into the frontend:** chat wouldn't work without a server session, and it bypasses the code path real uploads use.
- **Unlabelled replays:** reviewers who open the network tab would find a canned demo pretending to be live. A labelled replay with a one-click live run is more convincing.
