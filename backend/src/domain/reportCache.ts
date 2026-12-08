import { createHash } from "node:crypto";
import type { ChartSpec, Report, Step } from "../types";

/** What a finished analysis streamed, so the same file can be replayed without calling the model. */
export interface CachedAnalysis {
  steps: Step[];
  charts: ChartSpec[];
  report: Report;
  toolCalls: number;
  /** Starter questions sent after the report. */
  suggestions: string[];
}

export interface ReportCacheOptions {
  maxEntries?: number;
  ttlMs?: number;
  now?: () => number;
}

export function contentHash(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

/**
 * Reports keyed by file content and sheet (ADR 0006). The demo workbook loads on every visit; without
 * this, each page view would cost a full agent run and count against the visitor's rate limit.
 * Holds only the report and the tool results it streamed, never rows, and no user identity.
 */
export class ReportCache {
  private readonly entries = new Map<string, { value: CachedAnalysis; at: number }>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(opts: ReportCacheOptions = {}) {
    this.maxEntries = opts.maxEntries ?? 50;
    this.ttlMs = opts.ttlMs ?? 24 * 60 * 60 * 1000;
    this.now = opts.now ?? Date.now;
  }

  static key(hash: string, sheet: string): string {
    return `${hash}:${sheet}`;
  }

  get(key: string): CachedAnalysis | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh recency: Map order is the eviction order.
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit.value;
  }

  has(key: string): boolean {
    return this.get(key) !== undefined;
  }

  set(key: string, value: CachedAnalysis): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: this.now() });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
