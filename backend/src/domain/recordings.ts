import path from "node:path";
import { readdirSync, readFileSync } from "node:fs";
import { z } from "zod";
import type { ChartSpec, RecordingInfo, Source, Step } from "../types";
import type { CachedAnalysis } from "./reportCache";

/** A chat answer recorded for one of the demo's starter questions. */
export interface RecordedAnswer {
  question: string;
  steps: Step[];
  charts: ChartSpec[];
  text: string;
  sources: Source[];
  suggestions: string[];
  toolCalls: number;
}

export interface RecordedSheet {
  analysis: CachedAnalysis;
  answers: RecordedAnswer[];
}

/** The file `npm run record:demo` writes to backend/demo/ (ADR 0007). */
export interface DemoRecording extends RecordingInfo {
  version: 1;
  fileName: string;
  /** sha256 of the workbook it was recorded from: a different file never matches. */
  sha256: string;
  sheets: Record<string, RecordedSheet>;
}

// Structure check only: the content came from our own pipeline when it was recorded.
const stepSchema = z.object({ id: z.string(), tool: z.string(), label: z.string(), state: z.enum(["start", "end"]) }).passthrough();
const answerSchema = z.object({
  question: z.string().min(1),
  steps: z.array(stepSchema),
  charts: z.array(z.object({ id: z.string() }).passthrough()),
  text: z.string().min(1),
  sources: z.array(z.object({ id: z.string(), label: z.string() })),
  suggestions: z.array(z.string()),
  toolCalls: z.number(),
});
const recordingSchema = z.object({
  version: z.literal(1),
  fileName: z.string(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  model: z.string(),
  recordedAt: z.string(),
  sheets: z.record(
    z.string(),
    z.object({
      analysis: z.object({
        steps: z.array(stepSchema),
        charts: z.array(z.object({ id: z.string() }).passthrough()),
        report: z.object({ headline: z.string(), fallback: z.literal(false) }).passthrough(),
        toolCalls: z.number(),
        suggestions: z.array(z.string()),
      }),
      answers: z.array(answerSchema),
    })
  ),
});

export function parseRecording(json: unknown): DemoRecording {
  return recordingSchema.parse(json) as unknown as DemoRecording;
}

/** Questions match if they differ only in case, spacing or trailing punctuation. */
export function normalizeQuestion(q: string): string {
  return q.trim().toLowerCase().replace(/\s+/g, " ").replace(/[?.!\s]+$/, "");
}

/**
 * Recorded runs, served in place of live model calls for the exact file they were recorded from.
 * Unlike the report cache, they never expire: they ship with the repo.
 */
export class Recordings {
  private readonly analyses = new Map<string, CachedAnalysis>();
  private readonly answers = new Map<string, RecordedAnswer>();

  constructor(recordings: DemoRecording[] = []) {
    for (const r of recordings) {
      const recorded: RecordingInfo = { model: r.model, recordedAt: r.recordedAt };
      for (const [sheet, data] of Object.entries(r.sheets)) {
        this.analyses.set(`${r.sha256}:${sheet}`, { ...data.analysis, report: { ...data.analysis.report, recorded } });
        for (const a of data.answers) this.answers.set(`${r.sha256}:${sheet}:${normalizeQuestion(a.question)}`, a);
      }
    }
  }

  /** Loads every *.json in `dir`. A bad file is logged and skipped, never fatal. */
  static load(dir: string, log: (m: string) => void = console.warn): Recordings {
    let files: string[] = [];
    try {
      files = readdirSync(dir).filter((f) => f.endsWith(".json"));
    } catch {
      return new Recordings();
    }
    const list: DemoRecording[] = [];
    for (const f of files) {
      try {
        list.push(parseRecording(JSON.parse(readFileSync(path.join(dir, f), "utf8"))));
      } catch (err) {
        log(`Ignored recording ${f}: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`);
      }
    }
    return new Recordings(list);
  }

  analysis(hash: string, sheet: string): CachedAnalysis | undefined {
    return hash ? this.analyses.get(`${hash}:${sheet}`) : undefined;
  }

  answer(hash: string, sheet: string, question: string): RecordedAnswer | undefined {
    return hash ? this.answers.get(`${hash}:${sheet}:${normalizeQuestion(question)}`) : undefined;
  }

  get size(): number {
    return this.analyses.size;
  }
}
