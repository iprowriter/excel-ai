import { describe, expect, it } from "vitest";
import {
  applyAnalysisEvent,
  applyChatEvent,
  beginAnalysis,
  beginChat,
  failAnalysis,
  fromSnapshot,
  initialAnalysis,
  sourcesFromSteps,
  upsertStep,
  type AnalysisState,
} from "./reducers";
import { analysisEvents, chart, profile, report, snapshot } from "../test/fixtures";

const run = (events = analysisEvents) => events.reduce(applyAnalysisEvent, beginAnalysis(initialAnalysis, "financial_analysis_2026.xlsx"));

describe("analysis events", () => {
  it("build up the dashboard state", () => {
    const s = run();
    expect(s).toMatchObject({ status: "ready", sessionId: "s-1", activeSheet: "Sheet1", profile, report, error: null });
    expect(s.steps).toEqual([{ id: "t1", tool: "time_series", label: "Revenue by month", state: "done", summary: "5 periods", ms: undefined }]);
    expect(s.liveCharts).toEqual([chart]);
  });

  it("keep the profile and show the error when the model fails", () => {
    const s = run([
      analysisEvents[0],
      analysisEvents[1],
      { event: "error", data: { error: "The AI model is busy.", recoverable: true } },
      { event: "report", data: { ...report, fallback: true } },
      { event: "done", data: { ms: 1, toolCalls: 0 } },
    ]);
    expect(s.status).toBe("ready");
    expect(s.error).toBe("The AI model is busy.");
    expect(s.report?.fallback).toBe(true);
  });

  it("go back to idle when nothing arrived, and keep data on a late failure", () => {
    const empty = failAnalysis(beginAnalysis(initialAnalysis, "x.xlsx"), "Only .xlsx files are supported.");
    expect(empty).toMatchObject({ status: "idle", error: "Only .xlsx files are supported." });
    const late = failAnalysis(run(analysisEvents.slice(0, 2)), "Connection lost");
    expect(late).toMatchObject({ status: "ready", profile });
  });

  it("keep the session when switching sheets", () => {
    const s = beginAnalysis(run(), "financial_analysis_2026.xlsx", true);
    expect(s).toMatchObject({ status: "analyzing", sessionId: "s-1", report: null, messages: [] });
  });
});

describe("steps", () => {
  it("are updated in place by id", () => {
    const started = upsertStep([], { id: "t1", tool: "aggregate", label: "Aggregating…", state: "start" });
    const failed = upsertStep(started, { id: "t1", tool: "aggregate", label: "aggregate", state: "end", error: true, summary: "Unknown column" });
    expect(failed).toHaveLength(1);
    expect(failed[0].state).toBe("error");
  });

  it("give sources from successful data steps only", () => {
    const steps = [
      { id: "c1.1", tool: "aggregate", label: "Revenue by Product", state: "done" as const },
      { id: "c1.2", tool: "aggregate", label: "bad", state: "error" as const },
      { id: "c1.3", tool: "propose_chart", label: "Chart: x", state: "done" as const },
    ];
    expect(sourcesFromSteps(steps)).toEqual([{ id: "c1.1", label: "Revenue by Product" }]);
  });
});

describe("chat events", () => {
  const ready: AnalysisState = run();

  it("stream tokens, steps and charts into the assistant message", () => {
    let s = beginChat(ready, "Best margin?");
    expect(s.chatBusy).toBe(true);
    s = applyChatEvent(s, { event: "step", data: { id: "c1.1", tool: "aggregate", label: "Aggregating…", state: "start" } });
    s = applyChatEvent(s, { event: "step", data: { id: "c1.1", tool: "aggregate", label: "Margin by Product", state: "end" } });
    s = applyChatEvent(s, { event: "token", data: { text: "**Gamma**" } });
    s = applyChatEvent(s, { event: "token", data: { text: ", at 32.9%." } });
    s = applyChatEvent(s, { event: "chart", data: chart });
    s = applyChatEvent(s, { event: "suggestions", data: ["Why?"] });
    s = applyChatEvent(s, { event: "done", data: { ms: 1, toolCalls: 1 } });

    const [user, reply] = s.messages;
    expect(user).toMatchObject({ role: "user", content: "Best margin?" });
    expect(reply).toMatchObject({ role: "assistant", content: "**Gamma**, at 32.9%.", status: "done", sources: [{ id: "c1.1", label: "Margin by Product" }] });
    expect(reply.charts).toEqual([chart]);
    expect(s).toMatchObject({ chatBusy: false, suggestions: ["Why?"] });
  });

  it("turn an error into an apology the user can see", () => {
    let s = beginChat(ready, "?");
    s = applyChatEvent(s, { event: "error", data: { error: "The AI model is busy.", recoverable: true } });
    expect(s.messages[1]).toMatchObject({ status: "error", content: "Sorry, I couldn't answer that. The AI model is busy." });
    expect(s.chatBusy).toBe(false);
  });

  it("clear old suggestions when a new question starts", () => {
    const s = beginChat({ ...ready, suggestions: ["old"] }, "new");
    expect(s.suggestions).toEqual([]);
  });
});

describe("fromSnapshot", () => {
  it("restores a ready dashboard with chat history", () => {
    const s = fromSnapshot({ ...snapshot, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello", sources: [{ id: "c1.1", label: "x" }] }] });
    expect(s).toMatchObject({ status: "ready", sessionId: "s-1", report });
    expect(s.messages[1]).toMatchObject({ role: "assistant", content: "hello", status: "done", charts: [], sources: [{ id: "c1.1", label: "x" }] });
  });
});

describe("recorded runs and starter questions (ADR 0007)", () => {
  it("take starter suggestions from the analysis stream", () => {
    const s = run([...analysisEvents.slice(0, -1), { event: "suggestions", data: ["Best margin?"] }, analysisEvents.at(-1)!]);
    expect(s.suggestions).toEqual(["Best margin?"]);
  });

  it("mark a replayed chat answer as recorded", () => {
    let s = beginChat(run(), "Best margin?");
    s = applyChatEvent(s, { event: "token", data: { text: "Gamma." } });
    s = applyChatEvent(s, { event: "done", data: { ms: 1, toolCalls: 1, recorded: true } });
    expect(s.messages[1]).toMatchObject({ status: "done", recorded: true });
    const live = applyChatEvent(applyChatEvent(beginChat(run(), "x"), { event: "token", data: { text: "y" } }), { event: "done", data: { ms: 1, toolCalls: 0 } });
    expect(live.messages[1].recorded).toBeUndefined();
  });

  it("restore suggestions and recorded flags from a snapshot", () => {
    const s = fromSnapshot({ ...snapshot, messages: [{ role: "assistant", content: "a", recorded: true }] });
    expect(s.suggestions).toEqual(snapshot.suggestions);
    expect(s.messages[0].recorded).toBe(true);
  });
});
