# 0003. The report is validated JSON, not parsed markdown

- **Status:** Accepted, implemented in `backend/src/agent/report.ts`
- **Date:** 2026-12-08
- **Spec:** [03-api](../specs/03-api.md#report-schema)

## Context

The model returns markdown, and `src/utils/parseReport.ts` guesses sections from lines starting with `##` or wrapped in `**`. Small changes in model output break the layout. The UI can't tell an insight from a risk, can't render KPI tiles from the report, and can't link a claim to its data.

## Decision

The analyst agent's final answer is a `Report` JSON object, as instructed in the system prompt, so exploring and writing take one loop instead of an extra call. The server extracts the JSON (tolerating fences and prose) and validates it with a zod schema. On failure it retries once with the validation errors, then falls back to a minimal report built from the profile alone.

We don't use `withStructuredOutput`. Gemini's response-schema subset can't express the lenient parts of the schema: defaults, and coercing an unknown insight kind instead of failing the whole report. A post-hoc zod parse can, and it works the same with any provider.

```ts
Report = {
  headline: string                      // one sentence, ≤ 140 chars
  summary: string                       // 2–3 sentences
  kpis: { label, value: number, format: "number"|"currency"|"percent", change?: { value, unit: "%"|"pts"|"", period }, evidence: string[] }[]   // ≤ 4
  insights: { title, body, kind: "trend"|"comparison"|"anomaly"|"quality", severity: "info"|"watch"|"risk", evidence: string[] }[]
  recommendations: { text, evidence: string[] }[]
  charts: ChartSpec[]                   // attached by the server from propose_chart calls
  sources: { id, label }[]              // attached by the server: the tool results cited
  fallback: boolean                     // true when built from the profile alone
}
```

`evidence` lists tool-call ids from ADR 0002. A KPI's `value` must match (within 0.5%) a number in one of its evidence results, and the server drops KPIs that don't. A `change` that can't be found is removed, keeping the KPI. Percent KPIs written as 32.9 are normalised to 0.329.

## Consequences

- `parseReport.ts` is deleted, and the UI renders typed components.
- The KPI check catches the most damaging hallucination: a wrong headline number.
- Free-form prose is limited to `summary`, insight `body` and recommendations.
- Chat replies stay markdown, since they're conversational. The frontend renders them with `react-markdown`, without raw HTML.

## Alternatives considered

- **Keep markdown with stricter instructions.** It's still fragile and has no evidence links.
- **JSON mode without a schema.** It parses, but the shape still drifts.
