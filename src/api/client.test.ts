import { describe, expect, it, vi } from "vitest";
import { api, ApiError, streamEvents } from "./client";
import { analysisEvents, jsonResponse, snapshot, sse, streamResponse } from "../test/fixtures";
import type { StreamEvent } from "../types";

describe("streamEvents", () => {
  it("decodes a streamed body into typed events", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => streamResponse(sse(analysisEvents))));
    const events: StreamEvent[] = [];
    await streamEvents("/api/analyses", {}, (e) => events.push(e));
    expect(events.map((e) => e.event)).toEqual(analysisEvents.map((e) => e.event));
    expect(events[1].data).toEqual(analysisEvents[1].data);
  });

  it("skips malformed event data without failing the stream", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => streamResponse('event: token\ndata: {oops\n\nevent: done\ndata: {"ms":1,"toolCalls":0}\n\n')));
    const events: StreamEvent[] = [];
    await streamEvents("/x", {}, (e) => events.push(e));
    expect(events.map((e) => e.event)).toEqual(["done"]);
  });

  it("throws the server's error message with the status", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ error: "Only .xlsx files are supported." }, 400)));
    await expect(streamEvents("/x", {}, () => {})).rejects.toEqual(new ApiError("Only .xlsx files are supported.", 400));
  });

  it("explains a network failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))));
    await expect(streamEvents("/x", {}, () => {})).rejects.toThrow(/Can't reach the server/);
  });
});

describe("api", () => {
  it("posts the file as multipart form data", async () => {
    const fetchMock = vi.fn(async () => streamResponse(sse([])));
    vi.stubGlobal("fetch", fetchMock);
    await api.analyze(new File(["x"], "a.xlsx"), () => {});
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/analyses$/);
    expect(init.method).toBe("POST");
    expect((init.body as FormData).get("file")).toBeInstanceOf(File);
  });

  it("sends chat messages and sheet switches as JSON", async () => {
    const fetchMock = vi.fn(async () => streamResponse(sse([])));
    vi.stubGlobal("fetch", fetchMock);
    await api.ask("s/1", "hi", () => {});
    await api.switchSheet("s1", "Costs", () => {});
    const calls = fetchMock.mock.calls as unknown as [string, RequestInit][];
    expect(calls[0][0]).toMatch(/\/api\/sessions\/s%2F1\/messages$/);
    expect(JSON.parse(String(calls[0][1].body))).toEqual({ message: "hi" });
    expect(JSON.parse(String(calls[1][1].body))).toEqual({ sheet: "Costs" });
  });

  it("gets and deletes sessions", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(snapshot))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api.getSession("s-1")).toEqual(snapshot);
    await api.deleteSession("s-1");
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: "DELETE" });
  });
});
