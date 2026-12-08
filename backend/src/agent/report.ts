import { z } from "zod";
import type { ChartSpec, Insight, Kpi, Recommendation, Report, SheetProfile, Source } from "../types";
import type { ToolResult } from "./tools";
import { extractJsonObject } from "./text";

/** What the model must return (ADR 0003). Charts and sources are attached by the server. */
export const modelReportSchema = z.object({
  headline: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(1000),
  kpis: z
    .array(
      z.object({
        label: z.string().trim().min(1),
        value: z.number().finite(),
        format: z.enum(["number", "percent", "currency"]).default("number"),
        change: z
          .object({ value: z.number().finite(), unit: z.enum(["%", "pts", ""]).default(""), period: z.string().default("") })
          .optional(),
        evidence: z.array(z.string()).default([]),
      })
    )
    .max(6)
    .default([]),
  insights: z
    .array(
      z.object({
        title: z.string().trim().min(1),
        body: z.string().trim().min(1),
        kind: z.enum(["trend", "comparison", "anomaly", "quality"]).catch("trend"),
        severity: z.enum(["info", "watch", "risk"]).catch("info"),
        evidence: z.array(z.string()).default([]),
      })
    )
    .max(8)
    .default([]),
  recommendations: z
    .array(z.object({ text: z.string().trim().min(1), evidence: z.array(z.string()).default([]) }))
    .max(6)
    .default([]),
});

export type ModelReport = z.infer<typeof modelReportSchema>;

export type ParseOutcome = { ok: true; report: ModelReport } | { ok: false; error: string };

export function parseModelReport(text: string): ParseOutcome {
  let json: unknown;
  try {
    json = extractJsonObject(text);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Invalid JSON." };
  }
  const parsed = modelReportSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      error: parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
        .join("; "),
    };
  }
  return { ok: true, report: parsed.data };
}

function collectNumbers(value: unknown, out: number[] = []): number[] {
  if (typeof value === "number" && Number.isFinite(value)) out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => collectNumbers(v, out));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectNumbers(v, out));
  return out;
}

const close = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-9, 0.005 * Math.abs(b));

export interface KpiCheck {
  kept: Kpi[];
  dropped: { kpi: Kpi; reason: string }[];
}

/**
 * A KPI survives only if its value appears (within 0.5%) in a result it cites. A change that
 * can't be found is removed, keeping the KPI. This catches the most damaging hallucination: a
 * wrong headline number.
 */
export function checkKpis(kpis: ModelReport["kpis"], results: Map<string, ToolResult>): KpiCheck {
  const kept: Kpi[] = [];
  const dropped: KpiCheck["dropped"] = [];
  for (const raw of kpis) {
    const kpi: Kpi = { ...raw, evidence: raw.evidence.filter((id) => results.get(id)?.ok) };
    // Models often write 25.4 for 25.4%. Values are stored as fractions.
    if (kpi.format === "percent" && Math.abs(kpi.value) > 1.5) kpi.value = kpi.value / 100;

    const numbers = kpi.evidence.flatMap((id) => collectNumbers(results.get(id)!.data));
    if (kpi.evidence.length === 0) {
      dropped.push({ kpi, reason: "cites no successful tool result" });
      continue;
    }
    if (!numbers.some((n) => close(kpi.value, n))) {
      dropped.push({ kpi, reason: `value ${kpi.value} not found in ${kpi.evidence.join(", ")}` });
      continue;
    }
    if (kpi.change && !numbers.some((n) => close(kpi.change!.value, n))) delete kpi.change;
    kept.push(kpi);
  }
  return { kept: kept.slice(0, 4), dropped };
}

export function assembleReport(model: ModelReport, results: Map<string, ToolResult>, charts: ChartSpec[]): { report: Report; dropped: KpiCheck["dropped"] } {
  const valid = (ids: string[]) => ids.filter((id) => results.get(id)?.ok);
  const { kept, dropped } = checkKpis(model.kpis, results);
  const insights: Insight[] = model.insights.slice(0, 6).map((i) => ({ ...i, evidence: valid(i.evidence) }));
  const recommendations: Recommendation[] = model.recommendations.slice(0, 4).map((r) => ({ ...r, evidence: valid(r.evidence) }));

  const cited = new Set([
    ...kept.flatMap((k) => k.evidence),
    ...insights.flatMap((i) => i.evidence),
    ...recommendations.flatMap((r) => r.evidence),
    ...charts.map((c) => c.source),
  ]);
  const sources: Source[] = [...cited].map((id) => ({ id, label: results.get(id)!.label }));

  return {
    report: {
      headline: model.headline,
      summary: model.summary,
      kpis: kept,
      insights,
      recommendations,
      charts: charts.slice(0, 4),
      sources,
      fallback: false,
    },
    dropped,
  };
}

/** Used when the model fails: what we can say from the profile alone. */
export function fallbackReport(profile: SheetProfile): Report {
  const kinds = Object.values(profile.summary).reduce<Record<string, number>>((acc, c) => {
    acc[c.kind] = (acc[c.kind] ?? 0) + 1;
    return acc;
  }, {});
  const kindText = Object.entries(kinds)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
  return {
    headline: `Profiled ${profile.rows} rows and ${profile.columns.length} columns. The AI summary isn't available right now.`,
    summary: `Columns: ${kindText}. The statistics and data-quality checks below were computed directly from the sheet. Try the analysis again for an AI-written report.`,
    kpis: [],
    insights: profile.quality.map((q) => ({
      title: q.columns.length ? q.columns.join(", ") : "Sheet structure",
      body: q.message,
      kind: "quality" as const,
      severity: q.severity,
      evidence: [],
    })),
    recommendations: [],
    charts: [],
    sources: [],
    fallback: true,
  };
}
