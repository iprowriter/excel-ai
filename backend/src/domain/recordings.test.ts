import path from "node:path";
import os from "node:os";
import { mkdtempSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeQuestion, parseRecording, Recordings } from "./recordings";
import { recording } from "../test/helpers";
import { chunkText } from "../routes/sessions";
import type { Report } from "../types";

const report = { headline: "H", summary: "", kpis: [], insights: [], recommendations: [], charts: [], sources: [], fallback: false } as Report;

const HASH = "a".repeat(64);

describe("Recordings", () => {
  it("serves the analysis and answers for the exact file and sheet, marked as recorded", () => {
    const r = new Recordings([recording(HASH)]);
    expect(r.analysis(HASH, "Sheet1")?.report.recorded).toEqual({ model: "gemini-test", recordedAt: "2026-12-08T10:00:00.000Z" });
    expect(r.analysis(HASH, "Other")).toBeUndefined();
    expect(r.analysis("b".repeat(64), "Sheet1")).toBeUndefined();
    expect(r.analysis("", "Sheet1")).toBeUndefined();
    expect(r.answer(HASH, "Sheet1", "  which PRODUCT   earns most ")?.text).toBe("Gamma.");
    expect(r.answer(HASH, "Sheet1", "Which product earns least?")).toBeUndefined();
  });

  it("loads JSON files from a folder and skips bad ones", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "rec-"));
    writeFileSync(path.join(dir, "good.json"), JSON.stringify(recording(HASH)));
    writeFileSync(path.join(dir, "bad.json"), JSON.stringify({ ...recording(HASH), version: 2 }));
    writeFileSync(path.join(dir, "broken.json"), "{");
    writeFileSync(path.join(dir, "notes.txt"), "ignored");
    const logs: string[] = [];
    const r = Recordings.load(dir, (m) => logs.push(m));
    expect(r.size).toBe(1);
    expect(logs).toHaveLength(2);
    expect(Recordings.load(path.join(dir, "missing")).size).toBe(0);
  });

  it("rejects recordings of a failed run", () => {
    const failed = recording(HASH);
    failed.sheets.Sheet1.analysis.report = { ...report, fallback: true };
    expect(() => parseRecording(failed)).toThrow();
  });

  it("normalises questions", () => {
    expect(normalizeQuestion("  Best   margin?! ")).toBe("best margin");
  });
});

describe("chunkText", () => {
  it("splits at whitespace without losing a character", () => {
    const text = "| Product | Margin |\n|----------------------------------------------------|\n| **Gamma** | 32.9% |\n\nGamma leads.";
    const pieces = chunkText(text, 10);
    expect(pieces.join("")).toBe(text);
    expect(pieces.length).toBeGreaterThan(3);
    expect(chunkText("")).toEqual([]);
  });
});
