# Recorded demo runs

`npm run record:demo` (from `backend/`, with `GOOGLE_API_KEY` set) writes one JSON file here per workbook. The server replays it for that exact file instead of calling the model ([ADR 0007](../../docs/adr/0007-recorded-demo-runs.md)).

Re-record when you regenerate the workbook (`npm run make:demo`) or change prompts or tools. `src/analysis/demo.recording.test.ts` fails while a recording doesn't match its workbook. Review the output before committing it: it's what every visitor sees first.
