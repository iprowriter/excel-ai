# Specs

What to build, in the order to build it. Each spec has a status line and acceptance criteria; tick them in the PR that delivers them.

| Spec | Scope | Status |
| --- | --- | --- |
| [01 Ingestion & profiling](01-ingestion-and-profiling.md) | Parse workbooks, type columns, compute statistics | Done |
| [02 Analyst agent](02-analyst-agent.md) | Tool-calling agent for reports and chat | Done, live evals pending |
| [03 API](03-api.md) | Endpoints, streaming events, report schema | Done |
| [04 Dashboard UX](04-dashboard-ux.md) | The redesigned interface | Done, browser checks pending |

Open items are the unticked criteria in each spec: they need a live Gemini key or a real browser.

The demo workbook the app opens on first visit is `public/sample-sales-2025-2026.xlsx` (spec 04, ADR 0006). Running example used in specs 01–03 and most backend tests: `backend/src/test/fixtures/financial_analysis_2026.xlsx` (15 rows; Month, Product, Units Sold, Unit Price, Revenue, COGS, Operating Expenses, Net Profit, Profit Margin, Region; Jan–May 2026).
