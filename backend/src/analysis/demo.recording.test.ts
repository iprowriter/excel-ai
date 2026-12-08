import path from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseRecording } from "../domain/recordings";
import { contentHash } from "../domain/reportCache";
import { parseWorkbook, readWorkbook } from "./parse";

// Recordings in backend/demo must match the workbook they claim to replay (ADR 0007): otherwise the
// app would show a report that disagrees with its own data. Re-record with `npm run record:demo`.
const dir = path.resolve(__dirname, "../../demo");
const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];

describe.skipIf(files.length === 0)("recorded demo runs in backend/demo", () => {
  it.each(files)("%s is valid and matches its workbook", (file) => {
    const rec = parseRecording(JSON.parse(readFileSync(path.join(dir, file), "utf8")));
    const workbook = path.resolve(__dirname, "../../../public", rec.fileName);
    expect(existsSync(workbook), `${rec.fileName} is not in public/`).toBe(true);
    const buffer = readFileSync(workbook);
    expect(rec.sha256, "the workbook changed since it was recorded: run npm run record:demo").toBe(contentHash(buffer));
    const sheetNames = parseWorkbook(readWorkbook(buffer)).map((s) => s.name);
    for (const [sheet, data] of Object.entries(rec.sheets)) {
      expect(sheetNames).toContain(sheet);
      expect(data.analysis.suggestions.length, `${sheet} has no starter questions`).toBeGreaterThan(0);
      for (const q of data.analysis.suggestions) expect(data.answers.map((a) => a.question)).toContain(q);
    }
  });
});
