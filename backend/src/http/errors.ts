import multer from "multer";
import type { NextFunction, Request, Response } from "express";
import { WorkbookError } from "../analysis/parse";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const NOT_XLSX = "Only .xlsx files are supported.";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith(".xlsx")) return cb(new HttpError(400, NOT_XLSX));
    cb(null, true);
  },
});

// Express recognises error handlers by their four parameters, so _next must stay.
/** Turns errors thrown before a stream starts into `{ error }` JSON. Register last. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE" ? "Files are limited to 5 MB." : err.message;
    return res.status(400).json({ error: message });
  }
  if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
  if (err instanceof WorkbookError) return res.status(400).json({ error: err.message });
  if (err instanceof SyntaxError && "body" in err) return res.status(400).json({ error: "The request body is not valid JSON." });
  console.error(err);
  return res.status(500).json({ error: "Something went wrong. Please try again." });
}
