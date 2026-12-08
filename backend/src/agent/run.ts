import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import type { ChartSpec, ChatMessage, Report, SheetProfile, Source, StreamEvent, TypedRow } from "../types";
import type { AgentModels } from "./model";
import { runAgentLoop } from "./loop";
import { Toolbox } from "./tools";
import { assembleReport, fallbackReport, parseModelReport } from "./report";
import { normalizeContent, parseStringArray } from "./text";
import {
  FORCE_FINAL_CHAT,
  FORCE_FINAL_REPORT,
  REPORT_TASK,
  chatSystemPrompt,
  contextMessage,
  reportRetryPrompt,
  reportSystemPrompt,
  suggestionsPrompt,
} from "./prompts";

export const REPORT_BUDGET = 8;
export const REPORT_TIMEOUT_MS = 45_000;
export const CHAT_BUDGET = 4;
export const CHAT_TIMEOUT_MS = 20_000;
const HISTORY_MESSAGES = 20;

export interface AgentContext {
  fileName: string;
  profile: SheetProfile;
  table: TypedRow[];
  rowNumbers: number[];
  models: AgentModels;
  signal?: AbortSignal;
  emit: (e: StreamEvent) => void;
  log?: (message: string) => void;
}

async function collectText(ctx: AgentContext, messages: BaseMessage[]): Promise<string> {
  let text = "";
  for await (const chunk of await ctx.models.plain.stream(messages, { signal: ctx.signal })) {
    text += normalizeContent(chunk.content);
  }
  return text;
}

/** Report mode: explore with tools, then return a validated report (ADR 0002, 0003). */
export async function generateReport(ctx: AgentContext): Promise<{ report: Report; toolCalls: number }> {
  const toolbox = new Toolbox({ profile: ctx.profile, table: ctx.table, rowNumbers: ctx.rowNumbers }, "t");
  const result = await runAgentLoop({
    models: ctx.models,
    messages: [
      new SystemMessage(`${reportSystemPrompt(REPORT_BUDGET)}\n\n${contextMessage(ctx.fileName, ctx.profile)}`),
      new HumanMessage(REPORT_TASK),
    ],
    toolbox,
    budget: REPORT_BUDGET,
    timeoutMs: REPORT_TIMEOUT_MS,
    forceFinalPrompt: FORCE_FINAL_REPORT,
    signal: ctx.signal,
    onStep: (data) => ctx.emit({ event: "step", data }),
    onChart: (data) => ctx.emit({ event: "chart", data }),
  });

  let parsed = parseModelReport(result.text);
  if (!parsed.ok) {
    ctx.log?.(`Report JSON invalid, retrying: ${parsed.error}`);
    const retryText = await collectText(ctx, [...result.messages, new HumanMessage(reportRetryPrompt(parsed.error))]);
    parsed = parseModelReport(retryText);
  }
  if (!parsed.ok) {
    ctx.log?.(`Report JSON invalid after retry, using fallback: ${parsed.error}`);
    return { report: fallbackReport(ctx.profile), toolCalls: toolbox.callCount };
  }

  const { report, dropped } = assembleReport(parsed.report, toolbox.results, toolbox.charts);
  for (const d of dropped) ctx.log?.(`Dropped KPI "${d.kpi.label}": ${d.reason}`);
  return { report, toolCalls: toolbox.callCount };
}

export interface ChatAnswer {
  reply: string;
  charts: ChartSpec[];
  sources: Source[];
  toolCalls: number;
}

function historyMessages(history: ChatMessage[]): BaseMessage[] {
  return history.slice(-HISTORY_MESSAGES).map((m) => (m.role === "user" ? new HumanMessage(m.content) : new AIMessage(m.content)));
}

/** Chat mode: answer one question with a small tool budget, streaming the reply. */
export async function answerQuestion(
  ctx: AgentContext,
  history: ChatMessage[],
  report: Report | null,
  question: string,
  turn: number
): Promise<ChatAnswer> {
  const toolbox = new Toolbox({ profile: ctx.profile, table: ctx.table, rowNumbers: ctx.rowNumbers }, `c${turn}.`);
  const result = await runAgentLoop({
    models: ctx.models,
    messages: [
      new SystemMessage(`${chatSystemPrompt(CHAT_BUDGET)}\n\n${contextMessage(ctx.fileName, ctx.profile, report)}`),
      ...historyMessages(history),
      new HumanMessage(question),
    ],
    toolbox,
    budget: CHAT_BUDGET,
    timeoutMs: CHAT_TIMEOUT_MS,
    forceFinalPrompt: FORCE_FINAL_CHAT,
    signal: ctx.signal,
    onStep: (data) => ctx.emit({ event: "step", data }),
    onChart: (data) => ctx.emit({ event: "chart", data }),
    onToken: (text) => ctx.emit({ event: "token", data: { text } }),
  });

  const sources: Source[] = [...toolbox.results.values()]
    .filter((r) => r.ok && r.tool !== "propose_chart")
    .map((r) => ({ id: r.id, label: r.label }));
  return { reply: result.text.trim(), charts: toolbox.charts, sources, toolCalls: toolbox.callCount };
}

/** Three follow-up questions. Never throws: suggestions are optional. */
export async function suggestFollowUps(ctx: AgentContext, history: ChatMessage[], headline?: string): Promise<string[]> {
  try {
    const transcript = history
      .slice(-6)
      .map((m) => `${m.role.toUpperCase()}: ${m.content.slice(0, 500)}`)
      .join("\n");
    const text = await collectText(ctx, [new HumanMessage(suggestionsPrompt(ctx.fileName, ctx.profile, transcript, headline))]);
    return parseStringArray(text);
  } catch (err) {
    if (ctx.signal?.aborted) return [];
    ctx.log?.(`Suggestions failed: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
}
