import { describe, expect, it } from "vitest";
import { createSseParser, type RawEvent } from "./sse";

function parseAll(chunks: string[]): RawEvent[] {
  const out: RawEvent[] = [];
  const p = createSseParser((e) => out.push(e));
  chunks.forEach((c) => p.push(c));
  p.flush();
  return out;
}

describe("createSseParser", () => {
  it("parses events split across chunks at any point", () => {
    const text = 'event: step\ndata: {"a":1}\n\nevent: done\ndata: {}\n\n';
    for (let cut = 1; cut < text.length; cut++) {
      expect(parseAll([text.slice(0, cut), text.slice(cut)])).toEqual([
        { event: "step", data: '{"a":1}' },
        { event: "done", data: "{}" },
      ]);
    }
  });

  it("joins multi-line data, ignores comments and handles CRLF", () => {
    expect(parseAll([": keep-alive\r\nevent: token\r\ndata: a\r\ndata: b\r\n\r\n"])).toEqual([{ event: "token", data: "a\nb" }]);
  });

  it("defaults the event name and flushes a trailing event without a blank line", () => {
    expect(parseAll(["data: x"])).toEqual([{ event: "message", data: "x" }]);
  });

  it("skips events without data", () => {
    expect(parseAll(["event: ping\n\n"])).toEqual([]);
  });
});
