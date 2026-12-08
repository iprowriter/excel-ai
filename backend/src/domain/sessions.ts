import { v4 as uuid } from "uuid";
import type { ChatMessage, Report, SessionSnapshot, SheetSummary } from "../types";
import type { ParsedSheet } from "../analysis/parse";
import type { ProfiledSheet } from "../analysis/profile";

/**
 * In-memory sessions (ADR 0005): parsed sheets, the active profile and typed rows, the report and
 * the chat. Lost on restart; one backend instance only.
 */
export interface Session {
  id: string;
  fileName: string;
  /** sha256 of the uploaded file, for the report cache. Empty disables caching. */
  contentHash: string;
  sheets: ParsedSheet[];
  activeSheet: string;
  profiled: ProfiledSheet;
  report: Report | null;
  messages: ChatMessage[];
  /** True while a report or answer is being generated: one request at a time per session. */
  busy: boolean;
  /** Latest suggested questions, restored with the session. */
  suggestions: string[];
  /** Chat turn counter, used to give tool results unique ids. */
  turn: number;
  lastUsed: number;
}

export interface SessionStoreOptions {
  ttlMs?: number;
  maxSessions?: number;
  maxMessages?: number;
  now?: () => number;
}

export function summarizeSheets(sheets: ParsedSheet[]): SheetSummary[] {
  return sheets.map((s) => ({ name: s.name, rows: s.rows.length, columns: s.headers.length }));
}

export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  private readonly ttlMs: number;
  private readonly maxSessions: number;
  private readonly maxMessages: number;
  private readonly now: () => number;

  constructor(opts: SessionStoreOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 60 * 60 * 1000;
    this.maxSessions = opts.maxSessions ?? 200;
    this.maxMessages = opts.maxMessages ?? 40;
    this.now = opts.now ?? Date.now;
  }

  get size(): number {
    return this.sessions.size;
  }

  private evict() {
    const now = this.now();
    for (const [id, s] of this.sessions) {
      if (now - s.lastUsed > this.ttlMs) this.sessions.delete(id);
    }
    // Map keeps insertion order, so the first keys are the oldest.
    while (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
  }

  create(data: { fileName: string; sheets: ParsedSheet[]; profiled: ProfiledSheet; contentHash?: string }): Session {
    this.evict();
    const session: Session = {
      id: uuid(),
      fileName: data.fileName,
      contentHash: data.contentHash ?? "",
      sheets: data.sheets,
      activeSheet: data.profiled.profile.sheetName,
      profiled: data.profiled,
      report: null,
      messages: [],
      suggestions: [],
      busy: false,
      turn: 0,
      lastUsed: this.now(),
    };
    this.sessions.set(session.id, session);
    return session;
  }

  get(id: string): Session | undefined {
    const s = this.sessions.get(id);
    if (!s) return undefined;
    if (this.now() - s.lastUsed > this.ttlMs) {
      this.sessions.delete(id);
      return undefined;
    }
    s.lastUsed = this.now();
    return s;
  }

  delete(id: string): boolean {
    return this.sessions.delete(id);
  }

  addMessages(session: Session, ...messages: ChatMessage[]) {
    session.messages.push(...messages);
    if (session.messages.length > this.maxMessages) {
      session.messages.splice(0, session.messages.length - this.maxMessages);
    }
  }

  snapshot(s: Session): SessionSnapshot {
    return {
      sessionId: s.id,
      fileName: s.fileName,
      sheets: summarizeSheets(s.sheets),
      activeSheet: s.activeSheet,
      profile: s.profiled.profile,
      report: s.report,
      messages: s.messages,
      suggestions: s.suggestions,
    };
  }
}
