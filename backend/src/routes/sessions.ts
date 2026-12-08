import express from "express";
import type { Request, RequestHandler } from "express";
import { pickSheet } from "../analysis/parse";
import { profileSheet } from "../analysis/profile";
import { AgentAbortedError } from "../agent/loop";
import { answerQuestion, suggestFollowUps } from "../agent/run";
import type { Session } from "../domain/sessions";
import { HttpError } from "../http/errors";
import { openEventStream } from "../http/sse";
import { agentContext, describeModelError, hasReplay, passLimiter, sleep, streamAnalysis, type Deps } from "./pipeline";
import type { RecordedAnswer } from "../domain/recordings";
import { toolVerbs, type ToolName } from "../agent/tools";
import type { EventStream } from "../http/sse";
import type { ChatMessage } from "../types";

export const MAX_MESSAGE_LENGTH = 2000;

/** Splits text at whitespace into ~40-character pieces. Lossless: the pieces join back to the input. */
export function chunkText(text: string, size = 40): string[] {
  const pieces: string[] = [];
  let current = "";
  for (const word of text.split(/(?<=\s)/)) {
    current += word;
    if (current.length >= size) {
      pieces.push(current);
      current = "";
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/** Streams a recorded answer like a live one: steps, then the text in pieces, then its charts. */
async function replayAnswer(answer: RecordedAnswer, stream: EventStream, paceMs: number) {
  const pieces = chunkText(answer.text);
  const beats = answer.steps.length * 2 + pieces.length;
  const gap = beats ? paceMs / beats : 0;
  for (const step of answer.steps) {
    stream.send({ event: "step", data: { id: step.id, tool: step.tool, label: `${toolVerbs[step.tool as ToolName] ?? "Working"}…`, state: "start" } });
    await sleep(gap, stream.signal);
    stream.send({ event: "step", data: step });
    await sleep(gap, stream.signal);
  }
  for (const text of pieces) {
    if (stream.signal.aborted) return;
    stream.send({ event: "token", data: { text } });
    await sleep(gap, stream.signal);
  }
  for (const chart of answer.charts) stream.send({ event: "chart", data: chart });
}
const IDLE_WAIT_MS = 5000;

async function waitUntilIdle(session: Session, maxMs: number): Promise<void> {
  const until = Date.now() + maxMs;
  while (session.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
}

export function sessionsRouter(deps: Deps, analysisLimiter: RequestHandler, messageLimiter: RequestHandler) {
  const router = express.Router();

  const load = (req: Request): Session => {
    const session = deps.store.get(String(req.params.id));
    if (!session) throw new HttpError(404, "Session expired. Upload the file again to continue.");
    return session;
  };
  const claim = (session: Session) => {
    if (session.busy) throw new HttpError(409, "Still working on the previous request.");
  };

  router.get("/:id", (req, res) => {
    res.json(deps.store.snapshot(load(req)));
  });

  router.delete("/:id", (req, res) => {
    deps.store.delete(String(req.params.id));
    res.status(204).end();
  });

  /**
   * Analyses a sheet: switching sheets, or re-running the active one when its report is missing
   * (the page reloaded mid-analysis, which cut the stream and stopped the agent).
   * `live: true` skips recordings and the cache ("Run it live") and is always rate-limited.
   */
  router.post("/:id/sheet", async (req, res) => {
    const session = load(req);
    const sheet = req.body?.sheet;
    if (typeof sheet !== "string" || !sheet) throw new HttpError(400, "sheet is required.");
    const live = req.body?.live === true;
    // After a reload, the cut-off run may still be shutting down; give it a moment instead of a 409.
    await waitUntilIdle(session, IDLE_WAIT_MS);
    claim(session);
    const same = sheet === session.activeSheet;
    const profiled = same ? session.profiled : profileSheet(pickSheet(session.sheets, sheet));
    if ((live || !hasReplay(deps, session.contentHash, sheet)) && !(await passLimiter(analysisLimiter, req, res))) return;
    session.profiled = profiled;
    session.activeSheet = sheet;
    session.report = null;
    if (!same) {
      // The chat was about the previous sheet; its numbers would now be misleading.
      session.messages = [];
      session.suggestions = [];
      session.turn = 0;
    }
    await streamAnalysis(session, openEventStream(res), deps, { live });
  });

  router.post("/:id/messages", async (req, res) => {
    const session = load(req);
    const message = req.body?.message;
    if (typeof message !== "string" || !message.trim()) throw new HttpError(400, "message is required.");
    if (message.length > MAX_MESSAGE_LENGTH) throw new HttpError(400, `Messages are limited to ${MAX_MESSAGE_LENGTH} characters.`);
    claim(session);
    // A starter question on the demo has a recorded answer (ADR 0007): free, so not rate-limited.
    const recorded = deps.recordings.answer(session.contentHash, session.activeSheet, message);
    if (!recorded && !(await passLimiter(messageLimiter, req, res))) return;

    const stream = openEventStream(res);
    const started = Date.now();
    let toolCalls = 0;
    session.busy = true;
    session.turn += 1;
    if (recorded) {
      try {
        toolCalls = recorded.toolCalls;
        await replayAnswer(recorded, stream, deps.replayPaceMs / 2);
        if (!stream.signal.aborted) {
          const reply: ChatMessage = { role: "assistant", content: recorded.text, charts: recorded.charts, sources: recorded.sources, recorded: true };
          deps.store.addMessages(session, { role: "user", content: message.trim() }, reply);
          session.suggestions = recorded.suggestions;
          if (recorded.suggestions.length) stream.send({ event: "suggestions", data: recorded.suggestions });
        }
      } finally {
        session.busy = false;
        stream.send({ event: "done", data: { ms: Date.now() - started, toolCalls, recorded: true } });
        stream.end();
      }
      return;
    }
    try {
      const ctx = agentContext(session, stream, deps);
      const answer = await answerQuestion(ctx, session.messages, session.report, message.trim(), session.turn);
      toolCalls = answer.toolCalls;
      const reply: ChatMessage = { role: "assistant", content: answer.reply, charts: answer.charts, sources: answer.sources };
      deps.store.addMessages(session, { role: "user", content: message.trim() }, reply);
      session.suggestions = await suggestFollowUps(ctx, session.messages);
      stream.send({ event: "suggestions", data: session.suggestions });
    } catch (err) {
      if (!(err instanceof AgentAbortedError) && !stream.signal.aborted) {
        deps.log(`Chat failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}`);
        stream.send({ event: "error", data: { error: describeModelError(err), recoverable: true } });
      }
    } finally {
      session.busy = false;
      stream.send({ event: "done", data: { ms: Date.now() - started, toolCalls } });
      stream.end();
    }
  });

  return router;
}
