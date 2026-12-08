import "dotenv/config";
import path from "node:path";
import { readFileSync } from "node:fs";
import { createApp } from "./app";
import { isOrphanedGeminiError } from "./agent/model";
import { Recordings } from "./domain/recordings";

// @google/generative-ai tees each response stream and keeps a promise on the half LangChain never
// reads. When the network drops mid-stream, that promise rejects with no handler, and Node exits.
// The half LangChain reads fails too, and the agent handles it (error event, fallback report),
// so these orphans are safe to log. Anything else is a real bug: crash as Node would.
process.on("unhandledRejection", (reason) => {
  if (isOrphanedGeminiError(reason)) {
    console.warn(`Ignored an orphaned Gemini stream error: ${(reason as Error).message}`);
    return;
  }
  throw reason;
});

if (!process.env.GOOGLE_API_KEY) {
  console.warn("GOOGLE_API_KEY is not set: files will be profiled, but AI reports and chat will fail. See backend/.env.example.");
}

// Optional: analyse the demo workbook at startup so the first visitor gets the report instantly.
const warm: { buffer: Buffer; fileName: string }[] = [];
if (process.env.DEMO_WORKBOOK && process.env.GOOGLE_API_KEY) {
  try {
    const file = path.resolve(process.env.DEMO_WORKBOOK);
    warm.push({ buffer: readFileSync(file), fileName: path.basename(file) });
  } catch (err) {
    console.warn(`DEMO_WORKBOOK couldn't be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

// Recorded demo runs (ADR 0007): `npm run record:demo` writes them; they ship with the repo.
const recordings = Recordings.load(path.resolve(__dirname, "../demo"));
if (recordings.size) console.log(`Loaded ${recordings.size} recorded sheet analyses from backend/demo.`);

const app = createApp({ allowedOrigins: process.env.ALLOWED_ORIGINS, warm, recordings });
const port = Number(process.env.PORT ?? 4000);
app.listen(port, () => console.log(`Server running on port ${port}`));
