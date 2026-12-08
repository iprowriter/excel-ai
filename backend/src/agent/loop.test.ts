import { describe, expect, it } from "vitest";
import { AIMessage, ToolMessage } from "@langchain/core/messages";
import { AgentAbortedError, isTransientStreamError, runAgentLoop, type LoopOptions } from "./loop";
import { isOrphanedGeminiError } from "./model";
import { Toolbox } from "./tools";
import { loadSample, scriptedModels } from "../test/helpers";
import type { Step } from "../types";

const { profile, table, rowNumbers } = loadSample();
const revenueByProduct = { name: "aggregate", args: { groupBy: ["Product"], metrics: [{ column: "Revenue", fn: "sum" }] } };

function options(models: LoopOptions["models"], extra: Partial<LoopOptions> = {}): LoopOptions {
  return {
    models,
    messages: [],
    toolbox: new Toolbox({ profile, table, rowNumbers }),
    budget: 4,
    timeoutMs: 10_000,
    forceFinalPrompt: "FINAL NOW",
    ...extra,
  };
}

describe("runAgentLoop", () => {
  it("runs tools until the model answers, feeding results back", async () => {
    const models = scriptedModels([
      { toolCalls: [revenueByProduct] },
      {
        text: "Beta has the most revenue.",
        inspect: (messages) => {
          const tool = messages.at(-1) as ToolMessage;
          expect(tool).toBeInstanceOf(ToolMessage);
          expect(JSON.parse(String(tool.content))).toMatchObject({ id: "t1", rows: expect.any(Array) });
        },
      },
    ]);
    const steps: Step[] = [];
    const tokens: string[] = [];
    const out = await runAgentLoop(options(models, { onStep: (s) => steps.push(s), onToken: (t) => tokens.push(t) }));

    expect(out).toMatchObject({ text: "Beta has the most revenue.", toolCalls: 1, hitLimit: false });
    expect(tokens.join("")).toBe("Beta has the most revenue.");
    expect(steps.map((s) => [s.id, s.state])).toEqual([
      ["t1", "start"],
      ["t1", "end"],
    ]);
    expect(steps[0].label).toBe("Aggregating…");
    expect(steps[1]).toMatchObject({ label: "Revenue by Product", summary: "3 groups", error: false });
  });

  it("assigns ids to tool calls that arrive without one and answers every call", async () => {
    const models = scriptedModels([{ toolCalls: [revenueByProduct, { ...revenueByProduct, id: "given" }] }, { text: "done" }]);
    const out = await runAgentLoop(options(models));
    const ai = out.messages.find((m) => m instanceof AIMessage) as AIMessage;
    expect(ai.tool_calls?.map((c) => c.id)).toEqual(["call_1", "given"]);
    const tools = out.messages.filter((m) => m instanceof ToolMessage) as ToolMessage[];
    expect(tools.map((t) => t.tool_call_id)).toEqual(["call_1", "given"]);
  });

  it("keeps additional_kwargs (Gemini thought signatures) on replayed AI messages", async () => {
    const models = scriptedModels([{ toolCalls: [revenueByProduct] }, { text: "ok" }]);
    const original = models.withTools.stream.bind(models.withTools);
    let first = true;
    models.withTools.stream = async (messages, opts) => {
      const stream = await original(messages, opts);
      if (!first) return stream;
      first = false;
      async function* withKwargs() {
        for await (const chunk of stream) {
          chunk.additional_kwargs = { signature: "sig" };
          yield chunk;
        }
      }
      return withKwargs();
    };
    const out = await runAgentLoop(options(models));
    expect((out.messages[0] as AIMessage).additional_kwargs).toMatchObject({ signature: "sig" });
  });

  it("enforces the tool budget, skipping extra calls and forcing a final answer without tools", async () => {
    const models = scriptedModels(
      [{ toolCalls: [revenueByProduct, revenueByProduct, revenueByProduct] }],
      [{ text: "Here is what I found.", inspect: (m) => expect(m.at(-1)?.content).toBe("FINAL NOW") }]
    );
    const out = await runAgentLoop(options(models, { budget: 2 }));
    expect(out).toMatchObject({ text: "Here is what I found.", toolCalls: 2, hitLimit: true });
    const skipped = out.messages.filter((m) => m instanceof ToolMessage && String(m.content).includes("Skipped"));
    expect(skipped).toHaveLength(1);
    expect(models.plain.remaining()).toBe(0);
  });

  it("forces a final answer when time runs out", async () => {
    let t = 0;
    const models = scriptedModels([{ toolCalls: [revenueByProduct] }], [{ text: "Out of time." }]);
    const out = await runAgentLoop(
      options(models, {
        timeoutMs: 1000,
        now: () => {
          t += 600;
          return t;
        },
      })
    );
    expect(out.hitLimit).toBe(true);
    expect(out.text).toBe("Out of time.");
  });

  it("reports failed tool calls as error steps and lets the model recover", async () => {
    const models = scriptedModels([{ toolCalls: [{ name: "aggregate", args: { groupBy: ["Country"], metrics: [{ column: "Revenue", fn: "sum" }] } }] }, { text: "There is no Country column." }]);
    const steps: Step[] = [];
    const out = await runAgentLoop(options(models, { onStep: (s) => steps.push(s) }));
    expect(steps[1].error).toBe(true);
    expect(out.text).toBe("There is no Country column.");
  });

  it("emits charts", async () => {
    const models = scriptedModels([
      { toolCalls: [revenueByProduct] },
      { toolCalls: [{ name: "propose_chart", args: { type: "bar", title: "Revenue by product", source: "t1", x: "Product", y: ["Revenue"] } }] },
      { text: "Chart added." },
    ]);
    const charts: unknown[] = [];
    await runAgentLoop(options(models, { onChart: (c) => charts.push(c) }));
    expect(charts).toEqual([expect.objectContaining({ title: "Revenue by product", source: "t1" })]);
  });

  it("stops when aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(runAgentLoop(options(scriptedModels([{ text: "x" }]), { signal: controller.signal }))).rejects.toBeInstanceOf(AgentAbortedError);
  });

  it("propagates model errors", async () => {
    await expect(runAgentLoop(options(scriptedModels([{ error: new Error("429 quota") }])))).rejects.toThrow("429 quota");
  });

  it("retries a turn once when the stream drops before any output", async () => {
    const drop = new Error("[GoogleGenerativeAI Error]: Error reading from the stream");
    const models = scriptedModels([{ error: drop }, { text: "Recovered." }]);
    const out = await runAgentLoop(options(models));
    expect(out.text).toBe("Recovered.");

    const twice = scriptedModels([{ error: drop }, { error: drop }]);
    await expect(runAgentLoop(options(twice))).rejects.toThrow("Error reading from the stream");
  });
});

describe("isTransientStreamError / isOrphanedGeminiError", () => {
  it("recognise network drops and Gemini SDK errors, and nothing else", () => {
    const drop = new Error("[GoogleGenerativeAI Error]: Error reading from the stream");
    expect(isTransientStreamError(drop)).toBe(true);
    expect(isTransientStreamError(new Error("429 quota"))).toBe(false);
    expect(isOrphanedGeminiError(drop)).toBe(true);
    expect(isOrphanedGeminiError(new Error("[GoogleGenerativeAI Error]: Request aborted when reading from the stream"))).toBe(true);
    expect(isOrphanedGeminiError(new TypeError("x is undefined"))).toBe(false);
    expect(isOrphanedGeminiError("string")).toBe(false);
  });
});
