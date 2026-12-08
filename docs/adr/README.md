# Architecture Decision Records

Short records of decisions that shape the code, in [Michael Nygard's format](https://cognitect.com/blog/2011/11/15/documenting-architecture-decisions). Copy [`template.md`](template.md) to add one; never rewrite an accepted ADR, supersede it.

| # | Decision | Status |
| --- | --- | --- |
| [0001](0001-deterministic-profiling.md) | Compute statistics in code; the model only interprets them | Accepted, implemented |
| [0002](0002-tool-calling-analyst-agent.md) | Replace the single prompt with a tool-calling analyst agent | Accepted, implemented |
| [0003](0003-structured-report-output.md) | The report is validated JSON, not parsed markdown | Accepted, implemented |
| [0004](0004-stream-agent-progress-sse.md) | Stream agent progress and answers over Server-Sent Events | Accepted, implemented |
| [0005](0005-session-and-data-handling.md) | Workbook data stays server-side, in memory, with a TTL | Accepted, implemented (phase 1) |
| [0006](0006-demo-workbook-and-report-cache.md) | Open a demo workbook on first visit, and cache reports by file content | Accepted, implemented |
| [0007](0007-recorded-demo-runs.md) | Replay a recorded run of the demo instead of calling the model | Accepted, implemented |
| [0008](0008-recent-uploads-in-the-browser.md) | Keep recent uploads in the browser, and rebuild expired sessions from them | Accepted, implemented |
