import type { Response } from "express";
import type { StreamEvent } from "../types";

export interface EventStream {
  send: (e: StreamEvent) => void;
  end: () => void;
  /** Aborted when the client disconnects. */
  signal: AbortSignal;
  readonly closed: boolean;
}

/** Starts a Server-Sent Events response (ADR 0004). After this, errors go out as `error` events. */
export function openEventStream(res: Response): EventStream {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  // Stops nginx-style proxies from buffering the stream.
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const controller = new AbortController();
  let closed = false;
  res.on("close", () => {
    closed = true;
    controller.abort();
  });

  return {
    send(e) {
      if (closed || res.writableEnded) return;
      res.write(`event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`);
    },
    end() {
      if (!res.writableEnded) res.end();
    },
    signal: controller.signal,
    get closed() {
      return closed;
    },
  };
}
