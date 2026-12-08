import express from "express";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { ReportCache } from "./domain/reportCache";
import { Recordings } from "./domain/recordings";
import { createGeminiModels, type AgentModels } from "./agent/model";
import { SessionStore } from "./domain/sessions";
import { errorHandler } from "./http/errors";
import { analysesRouter } from "./routes/analyses";
import { warmCache } from "./routes/pipeline";
import { sessionsRouter } from "./routes/sessions";

export interface AppOptions {
  store?: SessionStore;
  getModels?: () => AgentModels;
  /** Comma-separated origins; unset allows any (local dev). */
  allowedOrigins?: string;
  cache?: ReportCache;
  /** Recorded demo runs (ADR 0007), usually Recordings.load("backend/demo"). */
  recordings?: Recordings;
  /** Replay time of a recorded analysis in ms (chat answers take half). Default 3000. */
  replayPaceMs?: number;
  /** Workbooks to analyse at startup so their reports are cached (the demo file). */
  warm?: { buffer: Buffer; fileName: string }[];
  /** Per IP per hour (docs/specs/03-api.md). Replays from the report cache don't count. */
  analysesPerHour?: number;
  messagesPerHour?: number;
  log?: (message: string) => void;
}

function limiter(limit: number, what: string) {
  return rateLimit({
    windowMs: 60 * 60 * 1000,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: `Too many ${what}. Please wait a while and try again.` });
    },
  });
}

export function createApp(opts: AppOptions = {}) {
  let models: AgentModels | undefined;
  const deps = {
    store: opts.store ?? new SessionStore(),
    cache: opts.cache ?? new ReportCache(),
    recordings: opts.recordings ?? new Recordings(),
    replayPaceMs: opts.replayPaceMs ?? 3000,
    getModels: opts.getModels ?? (() => (models ??= createGeminiModels())),
    log: opts.log ?? ((m: string) => console.warn(m)),
  };

  const app = express();
  const origins = opts.allowedOrigins?.split(",").map((o) => o.trim()).filter(Boolean);
  app.use(cors(origins?.length ? { origin: origins } : undefined));
  app.use(express.json({ limit: "100kb" }));

  const analysisLimiter = limiter(opts.analysesPerHour ?? 10, "analyses");
  const messageLimiter = limiter(opts.messagesPerHour ?? 60, "messages");

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });
  app.use("/api/analyses", analysesRouter(deps, analysisLimiter));
  app.use("/api/sessions", sessionsRouter(deps, analysisLimiter, messageLimiter));
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found." });
  });
  app.use(errorHandler);

  if (opts.warm?.length) {
    void (async () => {
      for (const file of opts.warm ?? []) {
        if (await warmCache(file, deps)) deps.log(`Cached the report for ${file.fileName}.`);
      }
    })();
  }

  return app;
}
