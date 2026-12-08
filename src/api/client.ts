import type { SessionSnapshot, StreamEvent } from "../types";
import { createSseParser } from "./sse";

export const API_URL: string = import.meta.env.VITE_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function send(path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiError(body?.error ?? `Request failed (${res.status}).`, res.status);
  }
  return res;
}

/** POSTs and reads the text/event-stream response, calling onEvent for each event. */
export async function streamEvents(path: string, init: RequestInit, onEvent: (e: StreamEvent) => void): Promise<void> {
  const res = await send(path, { ...init, method: "POST" });
  if (!res.body) throw new ApiError("The server sent an empty response.", res.status);

  const parser = createSseParser(({ event, data }) => {
    try {
      onEvent({ event, data: JSON.parse(data) } as StreamEvent);
    } catch (err) {
      if (err instanceof SyntaxError) return; // A malformed event shouldn't end the stream.
      throw err;
    }
  });
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parser.push(value);
  }
  parser.flush();
}

export const api = {
  /** Uploads a workbook. `restore` (a saved report and chat, as JSON) rebuilds an expired session instead of analysing (ADR 0008). */
  analyze(file: File, onEvent: (e: StreamEvent) => void, signal?: AbortSignal, restore?: string) {
    const form = new FormData();
    if (restore) form.append("restore", restore);
    form.append("file", file);
    return streamEvents("/api/analyses", { body: form, signal }, onEvent);
  },

  /** Analyses a sheet. `live` skips recorded runs and cached reports ("Run it live"). */
  switchSheet(sessionId: string, sheet: string, onEvent: (e: StreamEvent) => void, signal?: AbortSignal, live = false) {
    return streamEvents(
      `/api/sessions/${encodeURIComponent(sessionId)}/sheet`,
      { body: JSON.stringify(live ? { sheet, live } : { sheet }), headers: { "Content-Type": "application/json" }, signal },
      onEvent
    );
  },

  ask(sessionId: string, message: string, onEvent: (e: StreamEvent) => void, signal?: AbortSignal) {
    return streamEvents(
      `/api/sessions/${encodeURIComponent(sessionId)}/messages`,
      { body: JSON.stringify({ message }), headers: { "Content-Type": "application/json" }, signal },
      onEvent
    );
  },

  async getSession(sessionId: string): Promise<SessionSnapshot> {
    const res = await send(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "GET" });
    return res.json();
  },

  async deleteSession(sessionId: string): Promise<void> {
    await send(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  },
};
