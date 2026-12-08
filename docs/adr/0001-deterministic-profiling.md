# 0001. Compute statistics in code; the model only interprets them

- **Status:** Accepted, implemented in `backend/src/analysis/` (`parse.ts`, `profile.ts`, `quality.ts`)
- **Date:** 2026-12-08

## Context

The first version computed some statistics in the controller, then sent the whole structure to the model, including every raw cell value (`numericValues`, `textValues`), and asked it to "write insights". That caused several problems:

- **Token cost grew with the sheet.** A 5,000-row sheet sent every value, so the prompt size scaled with the data instead of with the number of columns.
- **The model did arithmetic.** It was asked to find trends in raw arrays, which LLMs do unreliably, and nothing checked the numbers it reported.
- **The statistics had bugs.** The median was wrong for even-length columns, the quartiles were index lookups rather than interpolated, columns that were blank in row 1 disappeared, and numbers stored as text (common in real workbooks, including our own sample's `Profit Margin`) were treated as categories.

## Decision

1. A pure module, `analysis/profile.ts`, owns column typing and statistics. It has no I/O, no LLM calls and unit tests.
2. Columns are typed as `numeric`, `date`, `categorical` or `text`, using a 95% parse threshold. Numeric text is coerced, and the coercion is flagged (`coercedFromText`) so the report can mention it as a data-quality issue.
3. Statistics follow spreadsheet conventions so users can check them in Excel: sample variance (`VAR.S`) and interpolated quartiles (`QUARTILE.INC`).
4. The profile holds no raw values (the old `numericValues` arrays are gone), so it can go to the model as it is. Prompts tell the model to quote numbers, not recompute them.
5. Categorical counts are aggregated on the server (top 10).
6. Data-quality checks are code too: numbers stored as text, columns that are formulas of others (`Revenue = Units Sold × Unit Price`) and where they disagree, columns that determine each other, and missing or constant columns. The model explains them; it never detects them.

## Consequences

- Prompt size depends on the number of columns, not rows.
- The model can only discuss what the profile contains. It can't answer "which month had the highest revenue for Beta?" from summary statistics alone. ADR 0002 fixes that with tools, not by putting rows back into the prompt.
- Variance values change slightly compared with the old population formula.

## Alternatives considered

- **Send a sample of rows (e.g. the first 100).** It's cheap, but the model still does arithmetic and a sample isn't representative. Rejected.
- **Let the model write and run code (pandas in a sandbox).** It's flexible, but needs sandbox infrastructure and a security review. It's reconsidered as a later option in ADR 0002.
