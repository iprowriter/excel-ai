# 04. Dashboard UX

- **Status:** Done. Checks in a real browser are pending (see the unticked criteria). Mockup: https://claude.ai/artifact/JUFZiuzpgjq3oh635RfhRK
- **Depends on:** 02, 03

## Problems with the current UI

- **Three fixed columns (15/60/25%)** with no breakpoints. The layout is unusable under about 1200 px, and the sidebar says so ("mobile responsiveness not included").
- **Two-step upload:** pick a file, then press "Analyze Excel".
- **Every chart for every column:** a histogram and a box plot per numeric column and a pie per text column. On the sample that's 16 charts, most of them meaningless (a histogram of 15 prices taking 3 values).
- **KPI tiles are column means** ("Revenue mean 73,246"), not business numbers ("Revenue 1,098,690, +40.5%").
- **Fake progress messages** while waiting.
- **The report is a wall of text**, and chat replies show raw markdown (`**bold**`).
- **Dark slate palette with low-contrast greys**, Vite template CSS still in `index.css`, and `DollarSign` icons on "Total Rows".

## Design principles

1. **Answer first.** The headline sentence and 4 KPIs are above the fold. The profile is secondary.
2. **Show the work.** Every number and chart can reveal the tool call behind it.
3. **Fewer, chosen charts.** The agent picks up to 4, each titled with the question it answers.
4. **Quality issues are visible, not buried.**
5. **Light, calm, dense.** It's a work tool: neutral ground, one accent, tabular numerals.

## Demo workbook

The app is a portfolio piece, so it never opens empty (ADR 0006). On first load it analyses `public/sample-sales-2025-2026.xlsx` and shows a green note: "Demo · You're looking at a fictional sales workbook. Upload your own .xlsx to analyse it, or download this one, change anything you like, and upload it again." The top bar's primary button reads **Upload your Excel** while the demo is open and **Upload another file** after. **Sample file** downloads the workbook; **Clear** deletes the analysis and shows the empty state, which stays put on refresh in that tab. If the tab's previous analysis has expired, the demo opens with a notice saying so.

With a recording in `backend/demo` (ADR 0007), the demo opens in about 3 s: the agent's steps replay, then the report with "Replay of a recorded run · date · model · **Run it live**". The assistant shows "Try asking" with three starter chips; those answers are recorded too (tagged "Recorded answer"), and anything typed goes to the model live.

What the demo shows, and where:

| Feature | In the demo |
| --- | --- |
| Title rows and a merged banner skipped; totals row excluded | Rows 1–3; row 453 "Total" |
| Real date cells, 23 months to last month | Jan 2025 – Nov 2026, summer/winter seasonality, Black Friday spikes |
| Formulas found | Revenue = Units Sold × Unit Price; Net Profit = Revenue − COGS − Marketing Spend; Profit Margin = Net Profit ÷ Revenue |
| Formula breaks flagged | 6 stale Profit Margin values |
| Text converted | Unit Price as "€129.00", Profit Margin as "23.4%" |
| Dependencies | Region ↔ Regional Manager (watch), Product → Category |
| Missing / constant | Customer Rating ~7% blank; Currency always EUR |
| Stories for the agent | West grows fastest, East declines; Summit Tent's margin squeezed by a price cut and cost rise; Alpine Jacket price rise; Solar Lantern launch in Apr 2025; an extra-zero data-entry outlier |
| Sheet switching, correlations | Marketing sheet: spend, clicks, conversions by channel |

## Layout

```
┌ Top bar: logo · file name + sheet tabs · Recent ▾ · Sample file · Clear · Upload ─────┐
├ Left rail (240) ─┬ Main (fluid, max 1100) ──────────────────────┬ Assistant (380) ─────┤
│ Data columns     │ Headline + summary                           │ Agent steps (live)   │
│  type icon+name  │ KPI row (4)                                  │ Messages (markdown)  │
│ Quality issues   │ Charts (2×2, agent-chosen, "from: t3")       │ Charts inline        │
│                  │ Insights list (kind, severity, evidence)     │ Suggestions          │
│                  │ Recommendations                              │ Input                │
└──────────────────┴──────────────────────────────────────────────┴──────────────────────┘
```

- Under 1200 px, the assistant becomes a slide-over opened from a button. Under 768 px, the left rail collapses into a "Data" sheet and the main content goes to one column.
- **Empty state** (after **Clear**): a full-width drop zone ("Drop an .xlsx here or browse"), "Open the demo workbook", a link to download the sample, and the privacy line. Dropping a file starts the analysis immediately, with no second button. Below it, **Your recent files**.
- **Recent files** (ADR 0008): the user's last 8 uploads (never the demo), kept in this browser. Each shows the file name, its last headline, sheet, size and age, and has a remove button. They're in a top-bar **Recent** menu while a file is open (with **Clear history**) and listed on the empty state. Opening one restores its report and chat, even after the server session has expired.
- **Working state:** the profile renders immediately (column list, row count). The main area shows the live agent steps from `step` events ("Revenue by Month ✓ 120 ms") and skeleton cards.

## Components

| Component | Notes |
| --- | --- |
| `KpiTile` | label, value (tabular numerals, formatted), change chip (▲ 40.5% Jan→May), evidence popover |
| `ChartCard` | title as a question, Recharts line or bar from `ChartSpec`, "from: Revenue by Month" link |
| `InsightItem` | kind icon, title, body, severity tag (info, watch, risk), evidence chips |
| `QualityBanner` | count + expandable list. Severity colours aren't the only signal: each has an icon and a label |
| `AgentSteps` | collapsible list of tool calls with label, status and duration |
| `ChatMessage` | markdown rendered (`react-markdown`), inline `ChartCard` when the agent proposes one |
| `ColumnList` | type icon (numeric #, date calendar, categorical tag, text Aa), name, missing % |

## Visual system

- **Font:** Inter, with `font-variant-numeric: tabular-nums` on numbers.
- **Colours:** ground `#F7F7F5`, surface `#FFFFFF`, ink `#1A1D21`, secondary text `#5B616B` (≥ 4.5:1 on white), border `#E4E4E0`, accent `#1F6F5C` (deep green, links and primary). Data colours for series: `#1F6F5C`, `#D08C2E`, `#4C6FB3`, chosen to differ in lightness as well as hue.
- **Severity:** info is grey, watch is amber `#9A5B00` on `#FFF4E0`, risk is `#A3302A` on `#FDECEA`.
- 8 px spacing grid, 12 px card radius, 1 px borders, no shadows beyond `0 1px 2px rgb(0 0 0 / .04)`.

## Accessibility

- Every interactive element is a real `button`, `a` or `input`. Icon-only buttons get `aria-label`.
- Charts have a text alternative: the evidence table is available under each chart.
- The live agent steps region uses `aria-live="polite"`.

## Acceptance criteria

- [x] Dropping a file shows the profile within 1 s
- [x] The demo workbook opens on first visit; a cached report replays instantly (ADR 0006)
- [x] The sample can be downloaded at any time (top bar, demo note, empty state) and re-uploaded
- [x] **Clear** deletes the analysis and keeps the upload screen after a refresh in that tab
- [x] Every report is followed by three starter questions as chips
- [x] A recorded demo run replays in ~3 s, is labelled as a replay, and can be re-run live (ADR 0007)
- [ ] `backend/demo/sample-sales-2025-2026.json` recorded with a real key and committed
- [ ] The full report arrives within 30 s with a live model
- [x] At most 4 charts on the dashboard, each with a question title and source line
- [x] KPI tiles show the agent's verified figures and change, not column means
- [x] Usable at 390 px wide (checked in Chrome: no horizontal overflow; the Recent menu fits the screen)
- [x] Chat renders markdown, and clicking a suggestion sends it (`components.test.tsx`)
- [x] Recent files reopen with their report and chat, also after the session expired or the server restarted (`App.test.tsx`, ADR 0008)
- [ ] Axe reports no contrast or labelling violations (not run yet)
