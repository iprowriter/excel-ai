import type { Request, RequestHandler, Response } from "express";
import type { AgentModels } from "../agent/model";
import { parseWorkbook, pickSheet, readWorkbook } from "../analysis/parse";
import { profileSheet } from "../analysis/profile";
import { contentHash } from "../domain/reportCache";
import { AgentAbortedError } from "../agent/loop";
import { fallbackReport } from "../agent/report";
import { generateReport, suggestFollowUps, type AgentContext } from "../agent/run";
import type { Recordings } from "../domain/recordings";
import type { Session, SessionStore } from "../domain/sessions";
import { summarizeSheets } from "../domain/sessions";
import type { EventStream } from "../http/sse";
import { ReportCache, type CachedAnalysis } from "../domain/reportCache";
import type { ChartSpec, Step, StreamEvent } from "../types";
import { toolVerbs, type ToolName } from "../agent/tools";

export interface Deps {
  store: SessionStore;
  cache: ReportCache;
  recordings: Recordings;
  /** How long a recorded analysis takes to replay; chat answers take half. 0 in tests. */
  replayPaceMs: number;
  /** Lazy so the server can start (and profile files) without an API key. */
  getModels: () => AgentModels;
  log: (message: string) => void;
}

export function agentContext(session: Session, stream: EventStream, deps: Deps): AgentContext {
  const { profile, table, rowNumbers } = session.profiled;
  return {
    fileName: session.fileName,
    profile,
    table,
    rowNumbers,
    models: deps.getModels(),
    signal: stream.signal,
    emit: stream.send,
    log: deps.log,
  };
}

export function describeModelError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/GOOGLE_API_KEY/.test(raw)) return "The AI model isn't configured on the server (missing API key).";
  if (/api key|permission|401|403/i.test(raw)) return "The AI model rejected the server's API key.";
  if (/quota|rate|429|resource exhausted/i.test(raw)) return "The AI model is busy or out of quota. Try again in a minute.";
  return "The AI model couldn't be reached.";
}

export function cacheKey(session: Session, sheet = session.activeSheet): string | null {
  return session.contentHash ? ReportCache.key(session.contentHash, sheet) : null;
}

/**
 * Runs the rate limiter only when the analysis isn't cached: replaying a cached report costs nothing,
 * so reloading the demo never uses up a visitor's allowance. Resolves false if the limiter answered 429.
 */
export function passLimiter(limiter: RequestHandler, req: Request, res: Response): Promise<boolean> {
  return new Promise((resolve, reject) => {
    Promise.resolve(limiter(req, res, (err?: unknown) => (err ? reject(err) : resolve(true)))).then(
      () => resolve(false),
      reject
    );
  });
}

/** Waits `ms`, returning early if the client disconnects. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
  });
}

/**
 * Replays a stored analysis with the same events a live run sends. Recorded runs are paced over
 * `paceMs` so the agent's steps are visible; plain cache hits replay at once.
 */
async function replay(cached: CachedAnalysis, stream: EventStream, paceMs: number) {
  const beats = cached.steps.length * 2 + cached.charts.length;
  const gap = beats ? paceMs / beats : 0;
  for (const step of cached.steps) {
    stream.send({ event: "step", data: { id: step.id, tool: step.tool, label: `${toolVerbs[step.tool as ToolName] ?? "Working"}…`, state: "start" } });
    await sleep(gap, stream.signal);
    stream.send({ event: "step", data: step });
    await sleep(gap, stream.signal);
  }
  for (const chart of cached.charts) {
    stream.send({ event: "chart", data: chart });
    await sleep(gap, stream.signal);
  }
}

/** A recorded run or a cached report exists for this file and sheet, so analysing it is free. */
export function hasReplay(deps: Deps, hash: string, sheet: string): boolean {
  return !!hash && (!!deps.recordings.analysis(hash, sheet) || deps.cache.has(ReportCache.key(hash, sheet)));
}

export interface AnalysisOptions {
  /** Ignore recordings and the cache, and don't cache the result ("Run it live"). */
  live?: boolean;
}

/**
 * Streams session → profile → steps/charts → report → suggestions → done for the active sheet.
 * Profile comes first, from code, so the dashboard has something real within a second.
 * A recorded run (ADR 0007) or a cached report is replayed instead of calling the model.
 */
export async function streamAnalysis(session: Session, stream: EventStream, deps: Deps, opts: AnalysisOptions = {}): Promise<void> {
  const started = Date.now();
  let toolCalls = 0;
  session.busy = true;
  try {
    stream.send({
      event: "session",
      data: { sessionId: session.id, fileName: session.fileName, sheets: summarizeSheets(session.sheets), activeSheet: session.activeSheet },
    });
    stream.send({ event: "profile", data: session.profiled.profile });

    const key = opts.live ? null : cacheKey(session);
    const recorded = opts.live ? undefined : deps.recordings.analysis(session.contentHash, session.activeSheet);
    const cached = recorded ?? (key ? deps.cache.get(key) : undefined);
    if (cached) {
      await replay(cached, stream, recorded ? deps.replayPaceMs : 0);
      if (stream.signal.aborted) return;
      session.report = cached.report;
      session.suggestions = cached.suggestions;
      toolCalls = cached.toolCalls;
      stream.send({ event: "report", data: session.report });
      if (cached.suggestions.length) stream.send({ event: "suggestions", data: cached.suggestions });
      return;
    }

    // Record what the agent streams, so a later upload of the same file can replay it.
    const steps: Step[] = [];
    const charts: ChartSpec[] = [];
    const recording: EventStream = {
      ...stream,
      send: (e: StreamEvent) => {
        if (e.event === "step" && e.data.state === "end") steps.push(e.data);
        if (e.event === "chart") charts.push(e.data);
        stream.send(e);
      },
    };

    let ctx: AgentContext | undefined;
    try {
      // Inside the try: getModels() throws when the API key is missing, and that must become an error event.
      ctx = agentContext(session, recording, deps);
      const out = await generateReport(ctx);
      toolCalls = out.toolCalls;
      session.report = out.report;
    } catch (err) {
      if (err instanceof AgentAbortedError || stream.signal.aborted) return;
      deps.log(`Report generation failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
      stream.send({ event: "error", data: { error: `${describeModelError(err)} The statistics below are still accurate.`, recoverable: true } });
      session.report = fallbackReport(session.profiled.profile);
    }
    stream.send({ event: "report", data: session.report });

    if (ctx && !session.report.fallback) {
      // Starter questions: a visitor with two minutes clicks a chip rather than typing.
      session.suggestions = await suggestFollowUps(ctx, [], session.report.headline);
      if (stream.signal.aborted) return;
      if (session.suggestions.length) stream.send({ event: "suggestions", data: session.suggestions });
      if (key) deps.cache.set(key, { steps, charts, report: session.report, toolCalls, suggestions: session.suggestions });
    }
  } finally {
    session.busy = false;
    stream.send({ event: "done", data: { ms: Date.now() - started, toolCalls } });
    stream.end();
  }
}

/**
 * Analyses a workbook with no client attached, so its report is cached before anyone asks for it.
 * Used at startup for the demo workbook (DEMO_WORKBOOK); failures are logged and otherwise ignored.
 */
export async function warmCache(file: { buffer: Buffer; fileName: string }, deps: Deps): Promise<boolean> {
  try {
    const sheets = parseWorkbook(readWorkbook(file.buffer));
    const session = deps.store.create({ fileName: file.fileName, sheets, profiled: profileSheet(pickSheet(sheets)), contentHash: contentHash(file.buffer) });
    let ok = false;
    const silent: EventStream = {
      send: (e) => {
        if (e.event === "report") ok = !e.data.fallback;
      },
      end: () => {},
      signal: new AbortController().signal,
      closed: false,
    };
    await streamAnalysis(session, silent, deps);
    deps.store.delete(session.id);
    return ok;
  } catch (err) {
    deps.log(`Couldn't pre-analyse ${file.fileName}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
