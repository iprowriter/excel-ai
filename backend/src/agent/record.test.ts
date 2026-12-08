import request from "supertest";
import { describe, expect, it } from "vitest";
import { recordWorkbook } from "./record";
import { createApp } from "../app";
import { Recordings } from "../domain/recordings";
import { makeWorkbook, parseSse, reportJson, scriptedModels, type ScriptedTurn } from "../test/helpers";
import type { Report } from "../types";

const workbook = makeWorkbook({
  Sales: [["Month", "Product", "Revenue"], ["2026-01", "A", 10], ["2026-02", "B", 20], ["2026-03", "A", 30], ["2026-04", "B", 40], ["2026-05", "A", 50]],
});
const revenueByProduct: ScriptedTurn = { toolCalls: [{ name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Revenue", fn: "sum" }] } }] };

function textParser(res: NodeJS.ReadableStream & { setEncoding: (e: string) => void }, cb: (err: Error | null, body: string) => void) {
  let body = "";
  res.setEncoding("utf8");
  res.on("data", (c: string) => (body += c));
  res.on("end", () => cb(null, body));
}

describe("recordWorkbook", () => {
  it("records a real run that the server then replays without the model", async () => {
    const models = scriptedModels(
      [revenueByProduct, { text: reportJson({ kpis: [], headline: "A leads revenue" }) }, revenueByProduct, { text: "**A**, with 90." }, { text: "B is behind." }],
      [{ text: '["Which product leads?", "How did revenue trend?"]' }, { text: '["Why?"]' }, { text: '["And B?"]' }]
    );
    const rec = await recordWorkbook({ buffer: workbook, fileName: "w.xlsx", models, model: "gemini-test", now: () => new Date("2026-12-08T10:00:00Z") });
    expect(models.withTools.remaining()).toBe(0);
    expect(rec).toMatchObject({ version: 1, fileName: "w.xlsx", model: "gemini-test", recordedAt: "2026-12-08T10:00:00.000Z" });
    const sheet = rec.sheets.Sales;
    expect(sheet.analysis).toMatchObject({ toolCalls: 1, suggestions: ["Which product leads?", "How did revenue trend?"] });
    expect(sheet.analysis.steps).toEqual([expect.objectContaining({ tool: "aggregate", state: "end" })]);
    expect(sheet.answers.map((a) => [a.question, a.text, a.suggestions])).toEqual([
      ["Which product leads?", "**A**, with 90.", ["Why?"]],
      ["How did revenue trend?", "B is behind.", ["And B?"]],
    ]);
    expect(sheet.answers[0].sources).toEqual([expect.objectContaining({ id: "c1.1" })]);

    // Round trip: JSON on disk → Recordings → the app replays it with no model at all.
    const app = createApp({ getModels: () => scriptedModels([]), recordings: new Recordings([JSON.parse(JSON.stringify(rec))]), replayPaceMs: 0 });
    const events = parseSse((await request(app).post("/api/analyses").attach("file", workbook, "w.xlsx").buffer(true).parse(textParser)).body);
    expect((events.find((e) => e.event === "report")!.data as Report).headline).toBe("A leads revenue");
    const sessionId = (events[0].data as { sessionId: string }).sessionId;
    const chat = parseSse((await request(app).post(`/api/sessions/${sessionId}/messages`).send({ message: "Which product leads?" }).buffer(true).parse(textParser)).body);
    expect(chat.filter((e) => e.event === "token").map((e) => (e.data as { text: string }).text).join("")).toBe("**A**, with 90.");
    expect(chat.find((e) => e.event === "step")).toBeDefined();
  });

  it("refuses to record a failed run", async () => {
    const quota = scriptedModels([{ error: new Error("429 quota") }]);
    await expect(recordWorkbook({ buffer: workbook, fileName: "w.xlsx", models: quota, model: "m" })).rejects.toThrow("429 quota");
    const invalid = scriptedModels(Array(4).fill({ text: "not a report" }), Array(4).fill({ text: "still not a report" }));
    await expect(recordWorkbook({ buffer: workbook, fileName: "w.xlsx", models: invalid, model: "m" })).rejects.toThrow(/fell back/);
  });
});
