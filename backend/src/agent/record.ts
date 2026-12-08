import type { AgentModels } from "./model";
import { answerQuestion, generateReport, suggestFollowUps, type AgentContext } from "./run";
import { parseWorkbook, pickSheet, readWorkbook } from "../analysis/parse";
import { profileSheet } from "../analysis/profile";
import { contentHash } from "../domain/reportCache";
import { parseRecording, type DemoRecording, type RecordedAnswer } from "../domain/recordings";
import type { ChartSpec, ChatMessage, Step, StreamEvent } from "../types";

export interface RecordOptions {
  buffer: Buffer;
  fileName: string;
  models: AgentModels;
  model: string;
  log?: (line: string) => void;
  now?: () => Date;
}

/**
 * Runs the real agent on every sheet of a workbook and returns what it streamed, in the format the
 * server replays (ADR 0007): the report, its starter questions, and an answer to each of them.
 * Throws rather than record a failed run (fallback report, no starters, empty answer).
 */
export async function recordWorkbook(opts: RecordOptions): Promise<DemoRecording> {
  const log = opts.log ?? (() => {});
  const sheets = parseWorkbook(readWorkbook(opts.buffer));
  const recording: DemoRecording = {
    version: 1,
    fileName: opts.fileName,
    sha256: contentHash(opts.buffer),
    model: opts.model,
    recordedAt: (opts.now ?? (() => new Date()))().toISOString(),
    sheets: {},
  };

  for (const sheet of sheets.filter((s) => s.rows.length > 0)) {
    log(`${sheet.name}: analysing…`);
    const { profile, table, rowNumbers } = profileSheet(pickSheet(sheets, sheet.name));
    const run = () => {
      const steps: Step[] = [];
      const charts: ChartSpec[] = [];
      const emit = (e: StreamEvent) => {
        if (e.event === "step" && e.data.state === "end") {
          steps.push(e.data);
          log(`  ${e.data.error ? "✗" : "✓"} ${e.data.label}${e.data.summary ? ` (${e.data.summary})` : ""}`);
        }
        if (e.event === "chart") charts.push(e.data);
      };
      const ctx: AgentContext = { fileName: opts.fileName, profile, table, rowNumbers, models: opts.models, emit, log: (m) => log(`  ! ${m}`) };
      return { steps, charts, ctx };
    };

    const analysis = run();
    const { report, toolCalls } = await generateReport(analysis.ctx);
    if (report.fallback) throw new Error(`The report for ${sheet.name} fell back to the profile: not recording a failed run.`);
    log(`  Headline: ${report.headline}`);
    const starters = await suggestFollowUps(analysis.ctx, [], report.headline);
    if (starters.length === 0) throw new Error(`No starter questions for ${sheet.name}.`);
    log(`  Starters: ${starters.join(" | ")}`);

    const answers: RecordedAnswer[] = [];
    for (const [i, question] of starters.entries()) {
      const a = run();
      const answer = await answerQuestion(a.ctx, [], report, question, i + 1);
      if (!answer.reply) throw new Error(`Empty answer to "${question}".`);
      const history: ChatMessage[] = [
        { role: "user", content: question },
        { role: "assistant", content: answer.reply },
      ];
      const suggestions = await suggestFollowUps(a.ctx, history);
      log(`  Q: ${question}\n  A: ${answer.reply.slice(0, 140).replace(/\s+/g, " ")}${answer.reply.length > 140 ? "…" : ""}`);
      answers.push({ question, steps: a.steps, charts: answer.charts, text: answer.reply, sources: answer.sources, suggestions, toolCalls: answer.toolCalls });
    }

    recording.sheets[sheet.name] = { analysis: { steps: analysis.steps, charts: analysis.charts, report, toolCalls, suggestions: starters }, answers };
  }

  return parseRecording(recording); // the server must accept what we record
}
