import { z } from "zod";
import type { ChatMessage, Report } from "../types";

/**
 * What the browser saved about one of its recent uploads (ADR 0008), sent back with the file when
 * the server session has expired. It rebuilds the session without calling the model.
 *
 * It's client data, so it's validated strictly and capped. It only ever reaches that client's own
 * session; the worst a tampered copy can do is mislead its own author.
 */
const text = (max: number) => z.string().max(max);
const evidence = z.array(text(40)).max(20);
const format = z.enum(["number", "currency", "percent"]);
const cell = z.union([z.string().max(500), z.number(), z.boolean(), z.null()]);

const chartSchema = z.object({
  id: text(80),
  type: z.enum(["line", "bar", "stacked-bar", "scatter"]),
  title: text(300),
  source: text(80),
  sourceLabel: text(300),
  x: text(200),
  y: z.array(text(200)).min(1).max(12),
  format,
  data: z.array(z.record(z.string().max(200), cell)).max(400),
});
const sourceSchema = z.object({ id: text(80), label: text(300) });

const reportSchema = z.object({
  headline: text(500),
  summary: text(5000),
  kpis: z
    .array(
      z.object({
        label: text(120),
        value: z.number(),
        format,
        change: z.object({ value: z.number(), unit: z.enum(["%", "pts", ""]), period: text(80) }).optional(),
        evidence,
      })
    )
    .max(8),
  insights: z
    .array(
      z.object({
        title: text(200),
        body: text(2000),
        kind: z.enum(["trend", "comparison", "anomaly", "quality"]),
        severity: z.enum(["info", "watch", "risk"]),
        evidence,
      })
    )
    .max(12),
  recommendations: z.array(z.object({ text: text(1000), evidence })).max(8),
  charts: z.array(chartSchema).max(8),
  sources: z.array(sourceSchema).max(60),
  fallback: z.boolean(),
  recorded: z.object({ model: text(100), recordedAt: text(40) }).optional(),
});

const messageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: text(20000),
  charts: z.array(chartSchema).max(4).optional(),
  sources: z.array(sourceSchema).max(20).optional(),
  recorded: z.boolean().optional(),
});

const restoreSchema = z.object({
  sheet: text(200).optional(),
  report: reportSchema.nullable(),
  messages: z.array(messageSchema).max(40),
  suggestions: z.array(text(200)).max(6),
});

export interface SavedAnalysis {
  sheet?: string;
  report: Report | null;
  messages: ChatMessage[];
  suggestions: string[];
}

/** Parses the `restore` form field. Returns null if it's missing or invalid: then the file is analysed afresh. */
export function parseSavedAnalysis(raw: unknown): SavedAnalysis | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = restoreSchema.safeParse(JSON.parse(raw));
    return parsed.success ? (parsed.data as SavedAnalysis) : null;
  } catch {
    return null;
  }
}
