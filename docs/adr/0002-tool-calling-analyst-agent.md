# 0002. Replace the single prompt with a tool-calling analyst agent

- **Status:** Accepted, implemented in `backend/src/agent/`
- **Date:** 2026-12-08
- **Spec:** [02-analyst-agent](../specs/02-analyst-agent.md)

## Context

Today the analysis is one model call: profile in, markdown out. Chat is the same call with history attached. This caps what the product can do:

- It can't answer row-level or grouped questions ("revenue by region", "best month for Gamma", "is Region just a relabelling of Product?"). The profile doesn't hold that information and, per ADR 0001, raw rows must not go into prompts.
- It can't choose charts. The UI draws a histogram, a box plot and a pie for every column, whether or not they mean anything (15 histograms for a 15-row sheet).
- Its claims can't be traced back to the cells behind them.

## Decision

Introduce an **analyst agent**: a model in a loop with a small set of deterministic, read-only tools that run against the parsed rows held in the session.

```
upload ─► parse ─► profile (code) ─► Analyst agent ◄──► tools (code, over session rows)
                                         │
                                         ├─► report (structured, ADR 0003)
                                         └─► chart specs
chat message ─► same agent + same tools, smaller budget
```

- **Tools** (full list in the spec): `aggregate`, `time_series`, `correlate`, `find_outliers`, `get_rows`, `propose_chart`. Each is a pure function with a zod schema, row caps and unit tests. The profile, quality issues and derived columns go into the system prompt up front, so the planned `describe_columns` and `check_data_quality` tools would only have cost a round trip each, and were dropped.
- **One agent, two modes.** *Report mode* explores with a budget of 8 tool calls, then writes the report. *Chat mode* answers one question with a budget of 4 calls.
- **Hand-rolled loop on `@langchain/core`** (`model.bindTools()`, then execute the tool calls and append the results until the model stops calling tools or the budget runs out). It's about 60 lines we fully control, and it emits a step event per tool call for the UI (ADR 0004).
- **Evidence.** Every tool result gets an id, and report claims cite the ids (ADR 0003). The UI can show "from: aggregate Revenue by Region".
- **Provider stays Gemini via LangChain.** Tools and structured output go through LangChain interfaces, so swapping the model is a config change.

## Consequences

- Answers to grouped and row-level questions become possible and checkable.
- Latency and cost go up, from one call to roughly 3–9 per report. Mitigations: a budget cap, a fast model for exploration, and streaming progress so the wait is visible.
- Results become less deterministic: two runs may explore differently. Tests cover the tools exhaustively and the agent with recorded model responses.
- The session must now hold the rows, not just the profile (ADR 0005).

## Alternatives considered

- **Bigger prompt, more profile fields** (precompute group-bys for every pair of categorical and numeric columns). That's combinatorial and still can't answer arbitrary questions.
- **Code-interpreter agent** (the model writes pandas or JS, which runs in a sandbox). It's the most flexible, but needs a sandbox, has a larger security surface, and its results are harder to explain in the UI. Revisit if the tool set keeps growing.
- **LangGraph or a multi-agent setup** (planner, analyst, writer). That's too much machinery for one data source and one user. A single loop with modes covers the spec, so revisit if we add multi-file joins.
- **Text-to-SQL over DuckDB.** It's powerful and a good future backend for `aggregate`, but SQL errors from the model are another failure mode. The tool interface hides this choice, so we can switch later.
