import { describe, expect, it, vi } from "vitest";
import request from "supertest";
import { createApp, type AppOptions } from "./app";
import { parseWorkbook, pickSheet, readWorkbook } from "./analysis/parse";
import { profileSheet } from "./analysis/profile";
import { SessionStore } from "./domain/sessions";
import { Recordings } from "./domain/recordings";
import { contentHash } from "./domain/reportCache";
import type { AgentModels } from "./agent/model";
import { makeWorkbook, parseSse, recording, reportJson, sampleBuffer, scriptedModels, type ScriptedTurn } from "./test/helpers";
import type { Report, SessionSnapshot } from "./types";

const exploration: ScriptedTurn[] = [
  { toolCalls: [{ name: "aggregate", args: { groupBy: [], metrics: [{ column: "Revenue", fn: "sum" }] } }] },
  { toolCalls: [{ name: "time_series", args: { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month" } }] },
  { toolCalls: [{ name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] } }] },
  { toolCalls: [{ name: "propose_chart", args: { type: "bar", title: "Which product has the best margin?", source: "t3", x: "Product", y: ["Net Profit ÷ Revenue"] } }] },
  { text: reportJson() },
];

function setup(models: AgentModels | (() => AgentModels), opts: AppOptions = {}) {
  const store = new SessionStore();
  const logs: string[] = [];
  const getModels = typeof models === "function" ? models : () => models;
  const app = createApp({ store, getModels, log: (m) => logs.push(m), ...opts });
  return { app, store, logs };
}

function upload(app: ReturnType<typeof createApp>, file = sampleBuffer(), name = "financial_analysis_2026.xlsx") {
  return request(app).post("/api/analyses").attach("file", file, name).buffer(true).parse(textParser);
}

// supertest buffers text/event-stream as text with this parser.
function textParser(res: NodeJS.ReadableStream & { setEncoding: (e: string) => void }, cb: (err: Error | null, body: string) => void) {
  let body = "";
  res.setEncoding("utf8");
  res.on("data", (c: string) => (body += c));
  res.on("end", () => cb(null, body));
}

describe("GET /api/health", () => {
  it("is ok", async () => {
    const { app } = setup(scriptedModels([]));
    await request(app).get("/api/health").expect(200, { ok: true });
  });
});

describe("POST /api/analyses", () => {
  it("streams session, profile, steps, chart, report and done in order", async () => {
    const { app, store } = setup(scriptedModels(exploration));
    const res = await upload(app).expect(200);
    expect(res.headers["content-type"]).toMatch(/text\/event-stream/);
    const events = parseSse(res.body);
    const order = events.map((e) => e.event).filter((e, i, a) => e !== a[i - 1]);
    expect(order).toEqual(["session", "profile", "step", "chart", "report", "done"]);

    const report = events.find((e) => e.event === "report")!.data as Report;
    expect(report.headline).toMatch(/40\.5%/);
    expect(report.charts[0].title).toBe("Which product has the best margin?");
    expect(events.at(-1)!.data).toMatchObject({ toolCalls: 4 });

    const sessionId = (events[0].data as { sessionId: string }).sessionId;
    expect(store.get(sessionId)?.report?.headline).toBe(report.headline);
    expect(store.get(sessionId)?.busy).toBe(false);
  });

  it("sends the profile even when the model fails, then an error and a fallback report", async () => {
    const { app, logs } = setup(scriptedModels([{ error: new Error("[403] API key not valid") }]));
    const events = parseSse((await upload(app).expect(200)).body);
    expect(events.map((e) => e.event)).toEqual(["session", "profile", "error", "report", "done"]);
    expect(events[2].data).toEqual({ error: expect.stringContaining("rejected the server's API key"), recoverable: true });
    expect((events[3].data as Report).fallback).toBe(true);
    expect(logs[0]).toMatch(/Report generation failed/);
  });

  it("reports a missing API key without crashing", async () => {
    const { app } = setup(() => {
      throw new Error("GOOGLE_API_KEY is not set.");
    });
    const events = parseSse((await upload(app).expect(200)).body);
    expect(events.find((e) => e.event === "error")!.data).toMatchObject({ error: expect.stringContaining("missing API key") });
  });

  it("rejects bad input with JSON errors before streaming", async () => {
    const { app } = setup(scriptedModels([]));
    await request(app).post("/api/analyses").expect(400, { error: "No file uploaded." });
    await request(app).post("/api/analyses").attach("file", Buffer.from("a,b"), "data.csv").expect(400, { error: "Only .xlsx files are supported." });
    await request(app).post("/api/analyses").attach("file", Buffer.from("not a zip"), "x.xlsx").expect(400);
    await request(app)
      .post("/api/analyses")
      .attach("file", makeWorkbook({ Empty: [] }), "empty.xlsx")
      .expect(400, { error: "Every sheet in this workbook is empty." });
    await request(app).post("/api/analyses").attach("file", Buffer.alloc(6 * 1024 * 1024), "big.xlsx").expect(400, { error: "Files are limited to 5 MB." });
  });

  it("analyses the requested sheet", async () => {
    const { app } = setup(scriptedModels([{ text: reportJson({ kpis: [] }) }]));
    const file = makeWorkbook({ Sales: [["a"], [1]], Costs: [["Cost", "Team"], [5, "x"], [6, "y"]] });
    const res = await request(app).post("/api/analyses").field("sheet", "Costs").attach("file", file, "two.xlsx").buffer(true).parse(textParser);
    const session = parseSse(res.body)[0].data as { activeSheet: string; sheets: unknown[] };
    expect(session.activeSheet).toBe("Costs");
    expect(session.sheets).toHaveLength(2);
  });

  it("rate-limits new analyses per IP, but not replays of a cached file", async () => {
    const { app } = setup(scriptedModels([{ text: reportJson() }, { text: reportJson() }]), { analysesPerHour: 1 });
    await upload(app).expect(200);
    await upload(app).expect(200);
    const other = makeWorkbook({ S: [["Month", "Sales"], ["2026-01", 1], ["2026-02", 2], ["2026-03", 3], ["2026-04", 4], ["2026-05", 5]] });
    const res = await upload(app, other, "other.xlsx").expect(429);
    expect(res.body).toMatch(/Too many analyses/);
  });

  it("replays a cached report for the same file without calling the model", async () => {
    const models = scriptedModels(exploration);
    const { app, store } = setup(models);
    const first = parseSse((await upload(app)).body);
    const second = parseSse((await upload(app)).body);
    expect(models.withTools.remaining()).toBe(0);

    const strip = (events: typeof first) => events.filter((e) => e.event !== "session" && e.event !== "done");
    expect(strip(second)).toEqual(strip(first));
    expect(second.at(-1)!.data).toMatchObject({ toolCalls: 4 });
    const id = (second[0].data as { sessionId: string }).sessionId;
    expect(id).not.toBe((first[0].data as { sessionId: string }).sessionId);
    expect(store.get(id)?.report?.headline).toMatch(/40\.5%/);
  });

  it("pre-analyses warm-up files at startup, so the first upload replays instantly", async () => {
    const models = scriptedModels(exploration);
    const logs: string[] = [];
    const { app } = setup(models, { warm: [{ buffer: sampleBuffer(), fileName: "financial_analysis_2026.xlsx" }], log: (m) => logs.push(m) });
    await vi.waitFor(() => expect(logs).toContain("Cached the report for financial_analysis_2026.xlsx."));
    expect(models.withTools.remaining()).toBe(0);
    const events = parseSse((await upload(app)).body);
    expect(events.find((e) => e.event === "report")!.data).toMatchObject({ fallback: false });
    expect(events.filter((e) => e.event === "step")).toHaveLength(8);
  });

  it("doesn't cache a fallback report", async () => {
    const models = scriptedModels([{ error: new Error("429 quota") }, { text: reportJson() }]);
    const { app } = setup(models);
    const first = parseSse((await upload(app)).body);
    expect(first.find((e) => e.event === "report")!.data).toMatchObject({ fallback: true });
    const second = parseSse((await upload(app)).body);
    expect(second.find((e) => e.event === "report")!.data).toMatchObject({ fallback: false });
  });
});

async function analysed(models: AgentModels) {
  const ctx = setup(models);
  const events = parseSse((await upload(ctx.app)).body);
  const sessionId = (events[0].data as { sessionId: string }).sessionId;
  return { ...ctx, sessionId };
}

describe("sessions", () => {
  it("restores a snapshot and deletes on request", async () => {
    const { app, sessionId } = await analysed(scriptedModels(exploration));
    const snap = (await request(app).get(`/api/sessions/${sessionId}`).expect(200)).body as SessionSnapshot;
    expect(snap).toMatchObject({ sessionId, fileName: "financial_analysis_2026.xlsx", activeSheet: "Sheet1" });
    expect(snap.report?.headline).toMatch(/40\.5%/);
    await request(app).delete(`/api/sessions/${sessionId}`).expect(204);
    await request(app).get(`/api/sessions/${sessionId}`).expect(404, { error: "Session expired. Upload the file again to continue." });
  });

  it("answers chat messages over SSE and records them", async () => {
    const models = scriptedModels(
      [
        ...exploration,
        { toolCalls: [{ name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] } }] },
        { text: "**Gamma**, at 32.9%." },
      ],
      [{ text: '["Starter one?", "Starter two?", "Starter three?"]' }, { text: '["Why is Beta lower?", "Show margin by month", "Compare COGS"]' }]
    );
    const { app, store, sessionId } = await analysed(models);
    expect(store.snapshot(store.get(sessionId)!).suggestions).toEqual(["Starter one?", "Starter two?", "Starter three?"]);
    const res = await request(app)
      .post(`/api/sessions/${sessionId}/messages`)
      .send({ message: "Which product has the best margin?" })
      .buffer(true)
      .parse(textParser)
      .expect(200);
    const events = parseSse(res.body);
    expect([...new Set(events.map((e) => e.event))]).toEqual(["step", "token", "suggestions", "done"]);
    expect(events.find((e) => e.event === "suggestions")!.data).toHaveLength(3);

    const messages = store.get(sessionId)!.messages;
    expect(store.get(sessionId)!.suggestions).toEqual(["Why is Beta lower?", "Show margin by month", "Compare COGS"]);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({ role: "assistant", content: "**Gamma**, at 32.9%.", sources: [{ id: "c1.1" }] });
  });

  it("validates chat input and rejects concurrent requests", async () => {
    const { app, store, sessionId } = await analysed(scriptedModels(exploration));
    await request(app).post(`/api/sessions/${sessionId}/messages`).send({}).expect(400, { error: "message is required." });
    await request(app).post(`/api/sessions/${sessionId}/messages`).send({ message: "x".repeat(2001) }).expect(400);
    await request(app).post("/api/sessions/nope/messages").send({ message: "hi" }).expect(404);
    store.get(sessionId)!.busy = true;
    await request(app).post(`/api/sessions/${sessionId}/messages`).send({ message: "hi" }).expect(409);
  });

  it("does not record a failed chat turn", async () => {
    const { app, store, sessionId } = await analysed(scriptedModels([...exploration, { error: new Error("quota exceeded (429)") }]));
    const events = parseSse((await request(app).post(`/api/sessions/${sessionId}/messages`).send({ message: "hi" }).buffer(true).parse(textParser)).body);
    expect(events.map((e) => e.event)).toEqual(["error", "done"]);
    expect(events[0].data).toMatchObject({ error: expect.stringContaining("busy or out of quota") });
    expect(store.get(sessionId)!.messages).toEqual([]);
    expect(store.get(sessionId)!.busy).toBe(false);
  });

  it("switches sheets, re-running the analysis and clearing the chat", async () => {
    const models = scriptedModels([{ text: reportJson({ kpis: [] }) }, { text: reportJson({ kpis: [], headline: "Costs report" }) }]);
    const { app, store } = setup(models);
    const file = makeWorkbook({ Sales: [["Units", "Team"], [1, "a"], [2, "b"]], Costs: [["Cost", "Team"], [5, "x"], [6, "y"]] });
    const first = parseSse((await request(app).post("/api/analyses").attach("file", file, "two.xlsx").buffer(true).parse(textParser)).body);
    const sessionId = (first[0].data as { sessionId: string }).sessionId;
    store.get(sessionId)!.messages.push({ role: "user", content: "old" });

    const res = await request(app).post(`/api/sessions/${sessionId}/sheet`).send({ sheet: "Costs" }).buffer(true).parse(textParser).expect(200);
    const events = parseSse(res.body);
    expect(events[0].data).toMatchObject({ activeSheet: "Costs" });
    expect((events.find((e) => e.event === "report")!.data as Report).headline).toBe("Costs report");
    expect(store.get(sessionId)!.messages).toEqual([]);
    await request(app).post(`/api/sessions/${sessionId}/sheet`).send({ sheet: "Nope" }).expect(400, { error: 'There is no sheet named "Nope".' });
  });

  it("re-runs a report that was cut off, keeping the chat, after the cut-off run stops", async () => {
    const models = scriptedModels([{ text: reportJson({ kpis: [], headline: "Second try" }) }]);
    const { app, store } = setup(models);
    const file = makeWorkbook({ Sales: [["Units", "Team"], [1, "a"], [2, "b"]] });
    // The state a reload leaves behind: session created, no report, the old run still winding down.
    const sheets = parseWorkbook(readWorkbook(file));
    const session = store.create({ fileName: "one.xlsx", sheets, profiled: profileSheet(pickSheet(sheets)) });
    session.messages.push({ role: "user", content: "asked meanwhile" }, { role: "assistant", content: "answer" });
    session.busy = true;
    setTimeout(() => (session.busy = false), 150);

    const res = await request(app).post(`/api/sessions/${session.id}/sheet`).send({ sheet: "Sales" }).buffer(true).parse(textParser).expect(200);
    const events = parseSse(res.body);
    expect((events.find((e) => e.event === "report")!.data as Report).headline).toBe("Second try");
    expect(store.get(session.id)!.report?.headline).toBe("Second try");
    expect(store.get(session.id)!.messages).toHaveLength(2);
  });

  it("returns JSON 404 for unknown API routes and 400 for bad JSON", async () => {
    const { app } = setup(scriptedModels([]));
    await request(app).get("/api/nothing").expect(404, { error: "Not found." });
    await request(app).post("/api/sessions/x/messages").set("Content-Type", "application/json").send("{bad").expect(400, { error: "The request body is not valid JSON." });
  });
});

describe("recorded demo runs (ADR 0007)", () => {
  const sheetName = () => pickSheet(parseWorkbook(readWorkbook(sampleBuffer()))).name;
  const recordedSetup = (models: AgentModels, opts: AppOptions = {}) => {
    const rec = recording(contentHash(sampleBuffer()), sheetName());
    rec.sheets[sheetName()].analysis.steps = [{ id: "t1", tool: "aggregate", label: "Revenue by Product", state: "end", summary: "3 groups" }];
    return setup(models, { recordings: new Recordings([rec]), replayPaceMs: 0, ...opts });
  };
  const ask = (app: ReturnType<typeof createApp>, sessionId: string, message: string) =>
    request(app).post(`/api/sessions/${sessionId}/messages`).send({ message }).buffer(true).parse(textParser);

  it("replays the recorded report and starter questions without the model or the rate limit", async () => {
    const models = scriptedModels([]);
    const { app } = recordedSetup(models, { analysesPerHour: 1 });
    for (let i = 0; i < 3; i++) {
      const events = parseSse((await upload(app).expect(200)).body);
      expect(events.map((e) => e.event)).toEqual(["session", "profile", "step", "step", "report", "suggestions", "done"]);
      expect(events[2].data).toMatchObject({ state: "start", label: "Aggregating…" });
      expect(events.find((e) => e.event === "report")!.data).toMatchObject({ headline: "H", recorded: { model: "gemini-test" } });
      expect(events.find((e) => e.event === "suggestions")!.data).toEqual(["Which product earns most?"]);
    }
    // The replays left the allowance of 1 untouched: one unrecorded file goes through, the next doesn't.
    const other = (n: number) => makeWorkbook({ S: [["Month", "Sales"], ["2026-01", n], ["2026-02", 2], ["2026-03", 3], ["2026-04", 4], ["2026-05", 5]] });
    await upload(app, other(1), "other.xlsx").expect(200);
    await upload(app, other(2), "other2.xlsx").expect(429);
  });

  it("answers a starter question from the recording, and anything else live", async () => {
    const models = scriptedModels([{ text: "Live answer." }], [{ text: '["Next?"]' }]);
    const { app, store } = recordedSetup(models, { messagesPerHour: 1 });
    const sessionId = (parseSse((await upload(app)).body)[0].data as { sessionId: string }).sessionId;

    const recorded = parseSse((await ask(app, sessionId, "which product earns most").expect(200)).body);
    expect(recorded.filter((e) => e.event === "token").map((e) => (e.data as { text: string }).text).join("")).toBe("Gamma.");
    expect(recorded.at(-1)!.data).toMatchObject({ recorded: true, toolCalls: 1 });
    expect(store.get(sessionId)!.messages[1]).toMatchObject({ content: "Gamma.", recorded: true });
    expect(store.get(sessionId)!.suggestions).toEqual(["Why?"]);
    expect(models.withTools.remaining()).toBe(1);

    // Recorded answers don't use the allowance of 1, so this live one still goes through.
    const live = parseSse((await ask(app, sessionId, "Something else?").expect(200)).body);
    expect(live.filter((e) => e.event === "token").map((e) => (e.data as { text: string }).text).join("")).toBe("Live answer.");
    expect(live.at(-1)!.data).not.toHaveProperty("recorded");
    await ask(app, sessionId, "And another?").expect(429);
  });

  it("runs live on request, without caching over the recording", async () => {
    const models = scriptedModels([{ text: reportJson({ kpis: [], headline: "Live headline" }) }], [{ text: '["a?", "b?", "c?"]' }]);
    const { app } = recordedSetup(models);
    const sessionId = (parseSse((await upload(app)).body)[0].data as { sessionId: string }).sessionId;

    const res = await request(app).post(`/api/sessions/${sessionId}/sheet`).send({ sheet: sheetName(), live: true }).buffer(true).parse(textParser).expect(200);
    const report = parseSse(res.body).find((e) => e.event === "report")!.data as Report;
    expect(report.headline).toBe("Live headline");
    expect(report.recorded).toBeUndefined();

    const again = parseSse((await upload(app)).body).find((e) => e.event === "report")!.data as Report;
    expect(again).toMatchObject({ headline: "H", recorded: { model: "gemini-test" } });
  });

  it("paces the replay so the steps are visible", async () => {
    const { app } = recordedSetup(scriptedModels([]), { replayPaceMs: 300 });
    const started = Date.now();
    await upload(app).expect(200);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });
});

describe("restoring a recent upload whose session expired (ADR 0008)", () => {
  const saved = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      sheet: "Sheet1",
      report: { headline: "Saved headline", summary: "s", kpis: [], insights: [], recommendations: [], charts: [], sources: [], fallback: false },
      messages: [
        { role: "user", content: "Best margin?" },
        { role: "assistant", content: "Gamma.", sources: [{ id: "c1.1", label: "Margin by Product" }] },
      ],
      suggestions: ["Why?"],
      ...over,
    });
  const restore = (app: ReturnType<typeof createApp>, body: string) =>
    request(app).post("/api/analyses").field("restore", body).attach("file", sampleBuffer(), "financial_analysis_2026.xlsx").buffer(true).parse(textParser);

  it("rebuilds the session from the saved report and chat, without the model or the rate limit", async () => {
    const models = scriptedModels([]);
    const { app, store } = setup(models, { analysesPerHour: 1 });
    for (let i = 0; i < 3; i++) {
      const events = parseSse((await restore(app, saved()).expect(200)).body);
      expect(events.map((e) => e.event)).toEqual(["session", "profile", "report", "suggestions", "done"]);
      expect(events[2].data).toMatchObject({ headline: "Saved headline" });
      const session = store.get((events[0].data as { sessionId: string }).sessionId)!;
      expect(session.messages).toHaveLength(2);
      expect(session.turn).toBe(1);
      expect(session.suggestions).toEqual(["Why?"]);
    }
  });

  it("falls back to the default sheet when the saved one is gone", async () => {
    const { app } = setup(scriptedModels([]));
    const events = parseSse((await restore(app, saved({ sheet: "Deleted" })).expect(200)).body);
    expect(events[0].data).toMatchObject({ activeSheet: "Sheet1" });
  });

  it("analyses afresh when the saved data is invalid or has no report", async () => {
    for (const body of [saved({ report: { headline: 42 } }), saved({ messages: Array(41).fill({ role: "user", content: "x" }) }), saved({ report: null }), "{not json"]) {
      const models = scriptedModels([{ text: reportJson({ kpis: [], headline: "Fresh" }) }]);
      const { app } = setup(models);
      const events = parseSse((await restore(app, body).expect(200)).body);
      expect((events.find((e) => e.event === "report")!.data as Report).headline).toBe("Fresh");
    }
  });
});
