/**
 * Records the demo: runs the real agent on the demo workbook and saves what it streamed to
 * backend/demo/<workbook>.json, which the server replays instead of calling the model (ADR 0007).
 *
 * Run: cd backend && npm run record:demo        (needs GOOGLE_API_KEY in backend/.env)
 *      npm run record:demo -- path/to/other.xlsx
 *
 * Re-record after regenerating the workbook or changing prompts or tools:
 * demo.recording.test.ts fails while a recording doesn't match its workbook.
 */
import "dotenv/config";
import path from "node:path";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createGeminiModels, geminiModelName } from "../src/agent/model";
import { recordWorkbook } from "../src/agent/record";

const file = path.resolve(process.argv[2] ?? path.join(__dirname, "../../public/sample-sales-2025-2026.xlsx"));
const outDir = path.join(__dirname, "../demo");

async function main() {
  const fileName = path.basename(file);
  const recording = await recordWorkbook({
    buffer: readFileSync(file),
    fileName,
    models: createGeminiModels(),
    model: geminiModelName(),
    log: (line) => console.log(line),
  });
  mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${path.parse(fileName).name}.json`);
  writeFileSync(out, `${JSON.stringify(recording, null, 2)}\n`);
  console.log(`\nWrote ${path.relative(process.cwd(), out)} (${Object.keys(recording.sheets).length} sheets, model ${recording.model}). Review it, then commit it.`);
}

main().catch((err) => {
  console.error(`\nRecording failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
