# 02. Analyst agent

- **Status:** Done. Live evaluation with a real model is pending (see the unticked criteria).
- **ADRs:** [0002](../adr/0002-tool-calling-analyst-agent.md), [0003](../adr/0003-structured-report-output.md), [0004](../adr/0004-stream-agent-progress-sse.md)
- **Code:** `backend/src/agent/` (`tools.ts`, `loop.ts`, `run.ts`, `report.ts`, `prompts.ts`)

## Goal

Answer the questions an analyst would ask of a spreadsheet, using real calculations, and show the work.

## Tools

The profile, quality issues and derived columns are in the system prompt, so there are no tools for them (ADR 0002). All tools are pure functions over the typed rows and the `SheetProfile`. They're read-only and deterministic, and each has a zod input schema. Every result is capped at **50 rows** and gets an id (`t1`, `t2`, …) that the report cites.

| Tool | Input | Returns | Sample call → result |
| --- | --- | --- | --- |
| `aggregate` | `groupBy: string[]`, `metrics: {column, fn: sum\|mean\|median\|min\|max\|count}[]`, `filters?`, `sort?`, `limit?` | table | Revenue sum by Product → Beta 388,680 · Gamma 379,260 · Alpha 330,750 |
| `time_series` | `dateColumn`, `metric`, `fn`, `granularity: day\|week\|month\|quarter`, `splitBy?` | series + period-over-period change | Revenue by Month → 181,420 → 254,860 (+40.5%) |
| `correlate` | `columns: string[]` (numeric) | Pearson matrix with n | Revenue~Net Profit r=0.71 |
| `find_outliers` | `column`, `method: iqr\|zscore`, `groupBy?` | rows + reason | — |
| `get_rows` | `filters?`, `columns?`, `sort?`, `limit ≤ 50` | rows | Gamma, 2026-05 → 1 row |
| `propose_chart` | `ChartSpec` (see 03) referencing a prior tool result id | validated spec | line: Revenue by Month split by Product |

`filters` take the form `{ column, op: eq|neq|gt|gte|lt|lte|in|contains, value: string }[]`, where `in` separates values with `|`. Values are strings because Gemini's function schemas reject unions. Unknown columns return a tool error listing the valid names, so the model can correct itself. `aggregate` and `time_series` metrics include `ratio` (`sum(column) / sum(denominator)`, e.g. margin). `time_series` reports change in % and, for ratios, in percentage points.

## Loop

```
messages = [system(mode), user(task + compact profile)]
for step in 1..budget:
    ai = model.bindTools(tools).invoke(messages)
    if no ai.tool_calls: break
    for call in ai.tool_calls:
        emit step:start {id, tool, label}
        result = run(call)            # validated, capped, timed (2 s)
        emit step:end {id, summary}
        messages += toolMessage(result)
final = model.withStructuredOutput(schema).invoke(messages)   # report mode
       | model.stream(messages)                                # chat mode
```

| | Report mode | Chat mode |
| --- | --- | --- |
| Trigger | after upload | each user message |
| Tool budget | 8 calls | 4 calls |
| Output | `Report` (ADR 0003) | markdown reply + 3 suggestions + optional charts |
| Wall-clock limit | 45 s | 20 s |

When it hits a budget or time limit, the agent writes its answer from what it has and says what it didn't check.

### System prompt rules (in `ai/prompts.ts`)
1. Every number you state must come from a tool result. Cite it by id.
2. Prefer one `aggregate` over several `get_rows`.
3. If a question can't be answered from this sheet, say so and suggest what data would answer it.
4. Mention quality issues that affect a conclusion (e.g. "Region can't be separated from Product").
5. Choose at most 4 charts. Each must answer a question raised in the report.

## Expected report for the sample (a golden test, checked loosely)

- **Headline** in the spirit of "Revenue grew 40.5% from January to May, and margin improved from 20.4% to 29.0%."
- **Insight:** Gamma sells the fewest units (2,940 of 14,610) but earns the most profit (124,760, 45% of the total).
- **Insight:** Beta has the highest revenue (388,680) and the lowest margin (18.6%).
- **Quality:** Region can't be separated from Product, and Profit Margin is stored as truncated text.
- **Charts:** revenue by month split by product (line), and net profit by product (bar).

## Testing

- **Tools:** unit tests with the sample and synthetic edge cases (empty groups, all nulls, a 50-row cap).
- **Loop:** recorded model responses (fixtures), so CI doesn't call Gemini. Assert the event order, budget enforcement and fallback when the limit is hit.
- **Evals** (manual or nightly, real model): 20 question-and-answer pairs on the sample and 2 other workbooks. Pass if the stated numbers match the tool results and evidence ids resolve.

## Acceptance criteria

- [x] All 6 tools implemented with schemas and tests (`tools.test.ts`, which also checks the schemas are Gemini-safe)
- [x] The `aggregate` call for "Which product has the best margin?" returns Gamma at 32.9%, and chat cites it as a source (tool and API tests with a scripted model)
- [ ] With a live model, chat chooses that call by itself
- [ ] With a live model, "What were sales in Asia?" answers that there is no Asia region and lists the regions that exist
- [x] A report never exceeds 8 tool calls. Exceeding the budget or time still yields a valid report (`loop.test.ts`)
- [x] Every KPI value appears in a cited tool result (server-enforced, `report.test.ts`)
- [x] Loop tests run without network access
- [ ] Nightly evals: 20 question-and-answer pairs on three workbooks
