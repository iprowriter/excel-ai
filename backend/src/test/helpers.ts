import path from "node:path";
import { readFileSync } from "node:fs";
import XLSX from "xlsx";
import { AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import type { AgentModels, StreamingModel } from "../agent/model";
import { parseWorkbook, pickSheet, readWorkbook } from "../analysis/parse";
import { profileSheet } from "../analysis/profile";
import type { DemoRecording } from "../domain/recordings";
import type { Report } from "../types";

export const SAMPLE_PATH = path.resolve(__dirname, "fixtures/financial_analysis_2026.xlsx");
export const DEMO_PATH = path.resolve(__dirname, "../../../public/sample-sales-2025-2026.xlsx");

export function sampleBuffer(): Buffer {
  return readFileSync(SAMPLE_PATH);
}

export function loadSample() {
  const sheets = parseWorkbook(readWorkbook(sampleBuffer()));
  return { sheets, ...profileSheet(pickSheet(sheets)) };
}

/** Builds an .xlsx in memory from arrays of rows, one entry per sheet. */
export function makeWorkbook(sheets: Record<string, unknown[][]>, merges: Record<string, XLSX.Range[]> = {}): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    if (merges[name]) ws["!merges"] = merges[name];
    XLSX.utils.book_append_sheet(wb, ws, name);
  }
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

export interface ScriptedTurn {
  text?: string;
  toolCalls?: { name: string; args: Record<string, unknown>; id?: string }[];
  error?: Error;
  /** Called with the messages the model received, before it answers. */
  inspect?: (messages: BaseMessage[]) => void;
}

/** A model that plays back scripted turns, streaming text in two chunks like a real model. */
export function scriptedModel(turns: ScriptedTurn[]): StreamingModel & { calls: BaseMessage[][]; remaining: () => number } {
  const queue = [...turns];
  const calls: BaseMessage[][] = [];
  return {
    calls,
    remaining: () => queue.length,
    async stream(messages, options) {
      calls.push([...messages]);
      const turn = queue.shift();
      if (!turn) throw new Error("Scripted model ran out of turns.");
      turn.inspect?.(messages);
      if (turn.error) throw turn.error;
      async function* gen() {
        const text = turn!.text ?? "";
        const mid = Math.ceil(text.length / 2);
        for (const part of text ? [text.slice(0, mid), text.slice(mid)] : []) {
          if (options?.signal?.aborted) return;
          yield new AIMessageChunk({ content: part });
        }
        if (turn!.toolCalls?.length) {
          yield new AIMessageChunk({
            content: "",
            tool_call_chunks: turn!.toolCalls.map((c, index) => ({
              name: c.name,
              args: JSON.stringify(c.args),
              id: c.id,
              index,
              type: "tool_call_chunk" as const,
            })),
          });
        }
      }
      return gen();
    },
  };
}

export function scriptedModels(withTools: ScriptedTurn[], plain: ScriptedTurn[] = []): AgentModels & {
  withTools: ReturnType<typeof scriptedModel>;
  plain: ReturnType<typeof scriptedModel>;
} {
  return { withTools: scriptedModel(withTools), plain: scriptedModel(plain) };
}

export interface ParsedEvent {
  event: string;
  data: unknown;
}

export function parseSse(body: string): ParsedEvent[] {
  return body
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => {
      const event = block.match(/^event: (.*)$/m)?.[1] ?? "message";
      const data = block
        .split("\n")
        .filter((l) => l.startsWith("data: "))
        .map((l) => l.slice(6))
        .join("\n");
      return { event, data: JSON.parse(data) };
    });
}

/** A valid report reply citing the given ids. */
export function reportJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    headline: "Revenue grew 40.5% from January to May.",
    summary: "All products grew.",
    kpis: [{ label: "Revenue", value: 1098690, format: "number", change: { value: 40.5, unit: "%", period: "Jan→May" }, evidence: ["t1", "t2"] }],
    insights: [{ title: "Gamma leads profit", body: "124,760 profit.", kind: "comparison", severity: "info", evidence: ["t3"] }],
    recommendations: [{ text: "Review Beta costs.", evidence: ["t3"] }],
    ...overrides,
  });
}

const recordedReport = { headline: "H", summary: "", kpis: [], insights: [], recommendations: [], charts: [], sources: [], fallback: false } as Report;
/** A minimal recorded run for `sha256` (ADR 0007). */
export function recording(sha256: string, sheet = "Sheet1", over: Partial<DemoRecording> = {}): DemoRecording {
  return {
    version: 1,
    fileName: "f.xlsx",
    sha256,
    model: "gemini-test",
    recordedAt: "2026-12-08T10:00:00.000Z",
    sheets: {
      [sheet]: {
        analysis: { steps: [], charts: [], report: recordedReport, toolCalls: 3, suggestions: ["Which product earns most?"] },
        answers: [{ question: "Which product earns most?", steps: [], charts: [], text: "Gamma.", sources: [], suggestions: ["Why?"], toolCalls: 1 }],
      },
    },
    ...over,
  };
}
