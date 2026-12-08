import { describe, expect, it } from "vitest";
import { contentHash, ReportCache, type CachedAnalysis } from "./reportCache";
import type { Report } from "../types";

const entry = (headline: string): CachedAnalysis => ({
  steps: [],
  charts: [],
  toolCalls: 0,
  report: { headline, summary: "", kpis: [], insights: [], recommendations: [], charts: [], sources: [], fallback: false } as Report,
});

describe("ReportCache", () => {
  it("keys by content and sheet", () => {
    const cache = new ReportCache();
    const h = contentHash(Buffer.from("file"));
    expect(h).toHaveLength(64);
    expect(h).toBe(contentHash(Buffer.from("file")));
    cache.set(ReportCache.key(h, "Sales"), entry("a"));
    expect(cache.get(ReportCache.key(h, "Sales"))?.report.headline).toBe("a");
    expect(cache.has(ReportCache.key(h, "Marketing"))).toBe(false);
  });

  it("expires entries after the TTL", () => {
    let t = 0;
    const cache = new ReportCache({ ttlMs: 1000, now: () => t });
    cache.set("k", entry("a"));
    t = 999;
    expect(cache.has("k")).toBe(true);
    t = 2001;
    expect(cache.has("k")).toBe(false);
    expect(cache.size).toBe(0);
  });

  it("evicts the least recently used entry", () => {
    const cache = new ReportCache({ maxEntries: 2 });
    cache.set("a", entry("a"));
    cache.set("b", entry("b"));
    cache.get("a");
    cache.set("c", entry("c"));
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
    expect(cache.has("c")).toBe(true);
  });
});
