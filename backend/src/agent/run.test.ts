import { describe, expect, it } from "vitest";
import { SystemMessage } from "@langchain/core/messages";
import { answerQuestion, generateReport, suggestFollowUps, type AgentContext } from "./run";
import { loadSample, reportJson, scriptedModels, type ScriptedTurn } from "../test/helpers";
import type { StreamEvent } from "../types";

const { profile, table, rowNumbers } = loadSample();

const exploration: ScriptedTurn[] = [
  { toolCalls: [{ name: "aggregate", args: { groupBy: [], metrics: [{ column: "Revenue", fn: "sum" }] } }] },
  { toolCalls: [{ name: "time_series", args: { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month" } }] },
  { toolCalls: [{ name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] } }] },
];

function context(models: AgentContext["models"]) {
  const events: StreamEvent[] = [];
  const logs: string[] = [];
  const ctx: AgentContext = {
    fileName: "financial_analysis_2026.xlsx",
    profile,
    table,
    rowNumbers,
    models,
    emit: (e) => events.push(e),
    log: (m) => logs.push(m),
  };
  return { ctx, events, logs };
}

describe("generateReport", () => {
  it("explores, then returns a verified report", async () => {
    const models = scriptedModels([
      {
        ...exploration[0],
        inspect: (m) => {
          const system = String((m[0] as SystemMessage).content);
          expect(system).toContain("at most 8 tool calls");
          expect(system).toContain('"Product and Region match one-to-one');
        },
      },
      exploration[1],
      exploration[2],
      { text: reportJson() },
    ]);
    const { ctx, events } = context(models);
    const { report, toolCalls } = await generateReport(ctx);
    expect(toolCalls).toBe(3);
    expect(report.kpis[0]).toMatchObject({ label: "Revenue", value: 1098690, change: { value: 40.5 } });
    expect(report.sources.map((s) => s.label)).toContain("Revenue by month");
    expect(events.filter((e) => e.event === "step")).toHaveLength(6);
  });

  it("retries once with the validation errors, then succeeds", async () => {
    const models = scriptedModels([...exploration, { text: "Here is a summary in prose." }], [{ text: reportJson(), inspect: (m) => expect(String(m.at(-1)?.content)).toContain("not a valid report") }]);
    const { ctx, logs } = context(models);
    const { report } = await generateReport(ctx);
    expect(report.fallback).toBe(false);
    expect(logs[0]).toMatch(/retrying/);
  });

  it("falls back to a profile-only report when the retry also fails", async () => {
    const models = scriptedModels([{ text: "nope" }], [{ text: "still nope" }]);
    const { ctx } = context(models);
    const { report } = await generateReport(ctx);
    expect(report.fallback).toBe(true);
  });

  it("drops a KPI the evidence doesn't support and logs it", async () => {
    const models = scriptedModels([
      ...exploration,
      { text: reportJson({ kpis: [{ label: "Revenue", value: 2000000, format: "number", evidence: ["t1"] }] }) },
    ]);
    const { ctx, logs } = context(models);
    const { report } = await generateReport(ctx);
    expect(report.kpis).toEqual([]);
    expect(logs.some((l) => l.includes('Dropped KPI "Revenue"'))).toBe(true);
  });
});

describe("answerQuestion", () => {
  it("answers with tools, streams tokens and lists sources", async () => {
    const models = scriptedModels([
      { toolCalls: [{ name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] } }] },
      { text: "**Gamma**, at 32.9%." },
    ]);
    const { ctx, events } = context(models);
    const out = await answerQuestion(ctx, [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], null, "Which product has the best margin?", 3);
    expect(out.reply).toBe("**Gamma**, at 32.9%.");
    expect(out.sources).toEqual([{ id: "c3.1", label: "Net Profit ÷ Revenue by Product" }]);
    const tokens = events.filter((e) => e.event === "token").map((e) => (e.data as { text: string }).text);
    expect(tokens.join("")).toBe("**Gamma**, at 32.9%.");
    // System, two history messages, the question.
    expect(models.withTools.calls[0]).toHaveLength(4);
  });
});

describe("suggestFollowUps", () => {
  it("parses suggestions and swallows errors", async () => {
    const ok = context(scriptedModels([], [{ text: '["A?", "B?", "C?"]' }]));
    expect(await suggestFollowUps(ok.ctx, [])).toEqual(["A?", "B?", "C?"]);
    const bad = context(scriptedModels([], [{ error: new Error("boom") }]));
    expect(await suggestFollowUps(bad.ctx, [])).toEqual([]);
    expect(bad.logs[0]).toMatch(/Suggestions failed: boom/);
  });
});
