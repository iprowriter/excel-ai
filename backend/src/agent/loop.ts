import { AIMessage, HumanMessage, ToolMessage, type AIMessageChunk, type BaseMessage } from "@langchain/core/messages";
import type { ToolCall } from "@langchain/core/messages/tool";
import { concat } from "@langchain/core/utils/stream";
import type { ChartSpec, Step } from "../types";
import type { AgentModels, StreamingModel } from "./model";
import { Toolbox, toolVerbs, type ToolName } from "./tools";
import { normalizeContent } from "./text";

export class AgentAbortedError extends Error {
  constructor() {
    super("The request was cancelled.");
  }
}

export interface LoopOptions {
  models: AgentModels;
  messages: BaseMessage[];
  toolbox: Toolbox;
  /** Maximum tool calls. */
  budget: number;
  /** Soft limit: after this, the next model call is forced to answer without tools. */
  timeoutMs: number;
  /** Sent as a user message when the budget or time runs out. */
  forceFinalPrompt: string;
  signal?: AbortSignal;
  onStep?: (step: Step) => void;
  onChart?: (chart: ChartSpec) => void;
  /** Receives text deltas as the model streams them. */
  onToken?: (text: string) => void;
  now?: () => number;
}

export interface LoopResult {
  text: string;
  messages: BaseMessage[];
  toolCalls: number;
  hitLimit: boolean;
}

/** Network drops mid-stream ("Error reading from the stream", reset sockets): worth one retry. */
export function isTransientStreamError(err: unknown): boolean {
  const msg = err instanceof Error ? `${err.name} ${err.message}` : String(err);
  return /error reading from the stream|failed to parse stream|ECONNRESET|socket hang up|terminated|fetch failed|other side closed/i.test(msg);
}

/** Streams one model turn, forwarding text deltas, and returns the whole message. */
async function streamTurn(
  model: StreamingModel,
  messages: BaseMessage[],
  signal: AbortSignal | undefined,
  onToken?: (text: string) => void,
  retries = 1
): Promise<AIMessageChunk> {
  let gathered: AIMessageChunk | undefined;
  try {
    const stream = await model.stream(messages, { signal });
    for await (const chunk of stream) {
      if (signal?.aborted) throw new AgentAbortedError();
      const text = normalizeContent(chunk.content);
      if (text && onToken) onToken(text);
      gathered = gathered ? concat(gathered, chunk) : chunk;
    }
  } catch (err) {
    // Retry only if nothing reached the client yet; otherwise the user would see the text twice.
    if (retries > 0 && !gathered && !signal?.aborted && isTransientStreamError(err)) {
      return streamTurn(model, messages, signal, onToken, retries - 1);
    }
    throw err;
  }
  if (!gathered) throw new Error("The model returned an empty response.");
  return gathered;
}

function parseArgs(raw: string | undefined): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * LangChain drops streamed tool calls that arrive without an id. The Gemini adapter always sets
 * one, but other providers may not, so rebuild them from the raw chunks when that happens.
 */
function toolCallsOf(chunk: AIMessageChunk): ToolCall[] {
  const parsed = chunk.tool_calls ?? [];
  const raw = (chunk.tool_call_chunks ?? []).filter((c) => c.name);
  if (parsed.length >= raw.length) return parsed.map((c) => ({ ...c }));
  return raw.map((c) => ({ name: c.name!, args: parseArgs(c.args), id: c.id, type: "tool_call" as const }));
}

/** Keeps additional_kwargs: Gemini stores the thought signatures it needs back there. */
function toAIMessage(chunk: AIMessageChunk, toolCalls: ToolCall[] = []): AIMessage {
  return new AIMessage({
    content: chunk.content,
    tool_calls: toolCalls,
    additional_kwargs: chunk.additional_kwargs,
    response_metadata: chunk.response_metadata,
    id: chunk.id,
  });
}

/**
 * The analyst loop (ADR 0002): the model calls tools until it answers in text, or until the
 * budget or time runs out, when it is told to answer with what it has.
 */
export async function runAgentLoop(opts: LoopOptions): Promise<LoopResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const messages = [...opts.messages];
  let hitLimit = false;
  let callSeq = 0;

  for (;;) {
    if (opts.signal?.aborted) throw new AgentAbortedError();

    const outOfBudget = opts.toolbox.callCount >= opts.budget || now() - started > opts.timeoutMs;
    if (outOfBudget) {
      hitLimit = true;
      messages.push(new HumanMessage(opts.forceFinalPrompt));
      const final = await streamTurn(opts.models.plain, messages, opts.signal, opts.onToken);
      messages.push(toAIMessage(final));
      return { text: normalizeContent(final.content), messages, toolCalls: opts.toolbox.callCount, hitLimit };
    }

    const turn = await streamTurn(opts.models.withTools, messages, opts.signal, opts.onToken);
    const calls = toolCallsOf(turn);
    // Tool messages must be matched to their call by id.
    calls.forEach((c) => {
      if (!c.id) c.id = `call_${++callSeq}`;
    });
    messages.push(toAIMessage(turn, calls));

    if (calls.length === 0) {
      return { text: normalizeContent(turn.content), messages, toolCalls: opts.toolbox.callCount, hitLimit };
    }

    for (const call of calls) {
      if (opts.toolbox.callCount >= opts.budget) {
        // Every call needs a response, even the ones we skip.
        messages.push(
          new ToolMessage({ content: JSON.stringify({ error: "Skipped: tool budget used up." }), tool_call_id: call.id!, name: call.name })
        );
        continue;
      }
      const t0 = now();
      const pendingId = opts.toolbox.nextId();
      const verb = toolVerbs[call.name as ToolName] ?? "Working";
      opts.onStep?.({ id: pendingId, tool: call.name, label: `${verb}…`, state: "start" });
      const result = opts.toolbox.run(call.name, call.args);
      opts.onStep?.({
        id: pendingId,
        tool: call.name,
        label: result.label,
        state: "end",
        summary: result.summary,
        ms: Math.round(now() - t0),
        error: !result.ok,
      });
      if (result.chart) opts.onChart?.(result.chart);
      messages.push(new ToolMessage({ content: Toolbox.toModelContent(result), tool_call_id: call.id!, name: call.name }));
    }
  }
}
