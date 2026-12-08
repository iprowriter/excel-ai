# 01. Ingestion & profiling

- **Status:** Done. Tests: `analysis/*.test.ts`.
- **ADRs:** [0001](../adr/0001-deterministic-profiling.md), [0005](../adr/0005-session-and-data-handling.md)
- **Code:** `backend/src/analysis/parse.ts`, `profile.ts`, `quality.ts`

## Goal

Turn any reasonable `.xlsx` into a typed, trustworthy table and a profile, without an LLM, in under 1 second for 50k cells.

## Inputs

- `.xlsx` only, at most 5 MB, parsed in memory. `.xls` and `.csv` are out of scope for now.
- Every sheet is parsed. The **primary sheet** is the first non-empty one, and the user can switch.

## Behaviour

### Table extraction
- **Header row detection:** the first row in the top 10 where at least 60% of cells are non-empty strings and the row below isn't all strings. This handles title rows above the table ("Q1 Financials").
- **Duplicate or empty headers** become `Column 3`, or `Revenue (2)` for a repeat.
- **Totals rows:** a final row whose first text cell matches `/^(grand )?total/i` is excluded from statistics and reported in `quality`.
- **Merged cells:** the value fills the merged range, and this is noted in `quality`.
- `sheet_to_json(..., { defval: null, cellDates: true })`, with columns taken as the union of keys. ✅ done

### Column typing ✅ done
| Kind | Rule |
| --- | --- |
| `numeric` | ≥ 95% of non-empty cells parse as numbers, including numeric text ("0.217", "1,200"). Sets `coercedFromText`. |
| `date` | ≥ 95% are date cells or ISO-like strings (`2026-01`, `2026-01-31`) |
| `categorical` | ≤ 25 distinct values, with top 10 counts |
| `text` | everything else (IDs, free text), with 5 samples |

Numeric text also covers `"12%"` (→ 0.12, `format: "percent"`), currency (`"€1,200"`, `format: "currency"`) and accounting negatives (`"(350)"`). Fractions in a column whose name says margin, rate, percent or share get `format: "percent"`.

### Statistics ✅ done
count, missing, sum, mean, median, min, max, range, sample variance, std dev, Q1/Q3 (interpolated), IQR, outliers (1.5×IQR).

### Data-quality checks (new: `quality: Issue[]` on the sheet profile)
| Check | Example in the sample |
| --- | --- |
| Numbers stored as text | `Profit Margin` is text |
| Derived column mismatch: find A = B × C, B ÷ C, B − C, B + C or B − C − D (exactly, or within rounding for × and ÷) and flag rows that disagree with the rounded formula | `Profit Margin` is Net Profit ÷ Revenue, but rows 2, 3, 8 and 20 don't match it rounded to 3 decimals. Also found: Revenue = Units Sold × Unit Price, Net Profit = Revenue − COGS − Operating Expenses |
| Functional dependency between categoricals | `Product` → `Region` is one-to-one, so region and product effects can't be separated |
| Missing values over 5% in a column | none |
| Constant column | none |
| Totals row present | none |

`Issue = { kind, columns: string[], message: string, rows?: number[] }`. Quality checks are code, and the agent may only explain them.

## Output

`SheetProfile` (see `backend/src/types.ts`) with `quality: Issue[]` and `derived: DerivedColumn[]`, plus the typed rows for the agent tools. The session lists all sheets as `{ name, rows, columns }`.

## Acceptance criteria

- [x] Sample file: Month is `date`, Product and Region are `categorical`, Profit Margin is `numeric` with `coercedFromText`
- [x] Median and quartiles match Excel `MEDIAN` and `QUARTILE.INC`; variance matches `VAR.S`
- [x] Columns blank in row 1 are not lost
- [x] Raw values never appear in the model payload
- [x] Title rows above the header are skipped
- [x] Totals rows are excluded from statistics
- [x] All sheets are listed, and the primary sheet can be chosen (`sheet` form field on upload, or `POST /api/sessions/:id/sheet`)
- [x] Quality checks find the three issues above in the sample
- [x] 50k-cell workbook profiles in under 1 s on a laptop (`perf.test.ts`)
