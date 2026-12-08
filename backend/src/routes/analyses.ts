import express from "express";
import type { RequestHandler } from "express";
import { parseWorkbook, pickSheet, readWorkbook } from "../analysis/parse";
import { profileSheet } from "../analysis/profile";
import { HttpError, upload } from "../http/errors";
import { openEventStream } from "../http/sse";
import { contentHash } from "../domain/reportCache";
import { hasReplay, passLimiter, streamAnalysis, type Deps } from "./pipeline";
import { parseSavedAnalysis } from "../domain/restore";
import { summarizeSheets } from "../domain/sessions";

/**
 * POST /api/analyses: upload a workbook, stream the analysis.
 * With a valid `restore` field (a recent upload whose session expired, ADR 0008), the session is
 * rebuilt from the saved report and chat instead: no model call, no rate limit.
 */
export function analysesRouter(deps: Deps, limiter: RequestHandler) {
  const router = express.Router();

  router.post("/", upload.single("file"), async (req, res) => {
    if (!req.file) throw new HttpError(400, "No file uploaded.");
    const requested = typeof req.body?.sheet === "string" && req.body.sheet ? req.body.sheet : undefined;

    // Everything that can fail on bad input happens before the stream starts, so it's a 400.
    const sheets = parseWorkbook(readWorkbook(req.file.buffer));
    const saved = parseSavedAnalysis(req.body?.restore);
    if (saved?.report) {
      // The saved sheet may no longer exist if the user edited the file; then use the default sheet.
      const sheet = sheets.some((s) => s.name === saved.sheet && s.rows.length > 0) ? saved.sheet : undefined;
      const profiled = profileSheet(pickSheet(sheets, sheet));
      const session = deps.store.create({ fileName: req.file.originalname, sheets, profiled, contentHash: contentHash(req.file.buffer) });
      session.report = saved.report;
      session.messages = saved.messages.slice(-40);
      session.suggestions = saved.suggestions;
      session.turn = saved.messages.filter((m) => m.role === "user").length;
      const stream = openEventStream(res);
      stream.send({ event: "session", data: { sessionId: session.id, fileName: session.fileName, sheets: summarizeSheets(sheets), activeSheet: session.activeSheet } });
      stream.send({ event: "profile", data: profiled.profile });
      stream.send({ event: "report", data: session.report });
      if (session.suggestions.length) stream.send({ event: "suggestions", data: session.suggestions });
      stream.send({ event: "done", data: { ms: 0, toolCalls: 0 } });
      stream.end();
      return;
    }
    const profiled = profileSheet(pickSheet(sheets, requested));
    const hash = contentHash(req.file.buffer);
    if (!hasReplay(deps, hash, profiled.profile.sheetName) && !(await passLimiter(limiter, req, res))) return;
    const session = deps.store.create({ fileName: req.file.originalname, sheets, profiled, contentHash: hash });

    await streamAnalysis(session, openEventStream(res), deps);
  });

  return router;
}
