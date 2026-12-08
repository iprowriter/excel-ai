import type { ChartSpec, ChatMessage, Report, SessionSnapshot, SheetProfile, SheetSummary, Source, Step, StreamEvent } from "../types";

// Pure state transitions, kept apart from the store so they can be tested without React or fetch.

export type Status = "idle" | "analyzing" | "ready";

export interface StepView {
  id: string;
  tool: string;
  label: string;
  state: "running" | "done" | "error";
  summary?: string;
  ms?: number;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  charts: ChartSpec[];
  sources: Source[];
  steps: StepView[];
  status: "streaming" | "done" | "error";
  /** Replayed from a recording of a real run (ADR 0007). */
  recorded?: boolean;
}

export interface AnalysisState {
  status: Status;
  /** A problem the user should see: failed upload, model error, expired session. */
  error: string | null;
  sessionId: string | null;
  fileName: string | null;
  sheets: SheetSummary[];
  activeSheet: string | null;
  profile: SheetProfile | null;
  steps: StepView[];
  /** Charts proposed so far during an analysis (the report carries the final set). */
  liveCharts: ChartSpec[];
  report: Report | null;
  messages: UiMessage[];
  suggestions: string[];
  chatBusy: boolean;
}

export const initialAnalysis: AnalysisState = {
  status: "idle",
  error: null,
  sessionId: null,
  fileName: null,
  sheets: [],
  activeSheet: null,
  profile: null,
  steps: [],
  liveCharts: [],
  report: null,
  messages: [],
  suggestions: [],
  chatBusy: false,
};

let idCounter = 0;
export const nextId = (prefix: string) => `${prefix}-${++idCounter}`;

export function upsertStep(steps: StepView[], step: Step): StepView[] {
  const view: StepView = {
    id: step.id,
    tool: step.tool,
    label: step.label,
    state: step.state === "start" ? "running" : step.error ? "error" : "done",
    summary: step.summary,
    ms: step.ms,
  };
  const i = steps.findIndex((s) => s.id === step.id);
  if (i === -1) return [...steps, view];
  const copy = [...steps];
  copy[i] = view;
  return copy;
}

/** Sources for a live chat answer: the successful data steps (charts aren't sources). */
export function sourcesFromSteps(steps: StepView[]): Source[] {
  return steps.filter((s) => s.state === "done" && s.tool !== "propose_chart").map((s) => ({ id: s.id, label: s.label }));
}

/** A new analysis (upload or sheet switch). Keeps the session when switching sheets. */
export function beginAnalysis(state: AnalysisState, fileName: string, keepSession = false): AnalysisState {
  return {
    ...initialAnalysis,
    status: "analyzing",
    fileName,
    sessionId: keepSession ? state.sessionId : null,
    sheets: keepSession ? state.sheets : [],
    activeSheet: keepSession ? state.activeSheet : null,
  };
}

export function applyAnalysisEvent(state: AnalysisState, e: StreamEvent): AnalysisState {
  switch (e.event) {
    case "session":
      return { ...state, sessionId: e.data.sessionId, fileName: e.data.fileName, sheets: e.data.sheets, activeSheet: e.data.activeSheet };
    case "profile":
      return { ...state, profile: e.data };
    case "step":
      return { ...state, steps: upsertStep(state.steps, e.data) };
    case "chart":
      return { ...state, liveCharts: [...state.liveCharts, e.data] };
    case "report":
      return { ...state, report: e.data };
    case "suggestions":
      return { ...state, suggestions: e.data };
    case "error":
      return { ...state, error: e.data.error };
    case "done":
      return { ...state, status: state.profile ? "ready" : "idle" };
    default:
      return state;
  }
}

export function failAnalysis(state: AnalysisState, message: string): AnalysisState {
  // Keep whatever arrived (profile, report) so a late failure doesn't blank the page.
  return { ...state, status: state.profile ? "ready" : "idle", error: message };
}

export function beginChat(state: AnalysisState, question: string): AnalysisState {
  const user: UiMessage = { id: nextId("m"), role: "user", content: question, charts: [], sources: [], steps: [], status: "done" };
  const reply: UiMessage = { id: nextId("m"), role: "assistant", content: "", charts: [], sources: [], steps: [], status: "streaming" };
  return { ...state, messages: [...state.messages, user, reply], suggestions: [], chatBusy: true };
}

function updateLastAssistant(state: AnalysisState, fn: (m: UiMessage) => UiMessage): AnalysisState {
  const i = state.messages.findLastIndex((m) => m.role === "assistant");
  if (i === -1) return state;
  const messages = [...state.messages];
  messages[i] = fn(messages[i]);
  return { ...state, messages };
}

export function applyChatEvent(state: AnalysisState, e: StreamEvent): AnalysisState {
  switch (e.event) {
    case "step":
      return updateLastAssistant(state, (m) => {
        const steps = upsertStep(m.steps, e.data);
        return { ...m, steps, sources: sourcesFromSteps(steps) };
      });
    case "token":
      return updateLastAssistant(state, (m) => ({ ...m, content: m.content + e.data.text }));
    case "chart":
      return updateLastAssistant(state, (m) => ({ ...m, charts: [...m.charts, e.data] }));
    case "suggestions":
      return { ...state, suggestions: e.data };
    case "error":
      return failChat(state, e.data.error);
    case "done":
      return {
        ...updateLastAssistant(state, (m) => (m.status === "streaming" ? { ...m, status: "done", recorded: e.data.recorded || undefined } : m)),
        chatBusy: false,
      };
    default:
      return state;
  }
}

export function failChat(state: AnalysisState, message: string): AnalysisState {
  return {
    ...updateLastAssistant(state, (m) => ({
      ...m,
      status: "error",
      content: m.content || `Sorry, I couldn't answer that. ${message}`,
    })),
    chatBusy: false,
  };
}

export function fromSnapshot(s: SessionSnapshot): AnalysisState {
  return {
    ...initialAnalysis,
    status: "ready",
    sessionId: s.sessionId,
    fileName: s.fileName,
    sheets: s.sheets,
    activeSheet: s.activeSheet,
    profile: s.profile,
    report: s.report,
    messages: toUiMessages(s.messages),
    suggestions: s.suggestions ?? [],
  };
}

export function toUiMessages(messages: ChatMessage[]): UiMessage[] {
  return messages.map((m) => ({
    id: nextId("m"),
    role: m.role,
    content: m.content,
    charts: m.charts ?? [],
    sources: m.sources ?? [],
    steps: [],
    status: "done" as const,
    recorded: m.recorded,
  }));
}

/** The finished messages, as the server stores them: what a recent upload saves (ADR 0008). */
export function toChatMessages(messages: UiMessage[]): ChatMessage[] {
  return messages
    .filter((m) => m.status === "done")
    .map(({ role, content, charts, sources, recorded }) => ({ role, content, charts, sources, ...(recorded ? { recorded } : {}) }));
}
