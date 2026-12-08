import { describe, expect, it } from "vitest";
import { SessionStore } from "./sessions";
import { loadSample } from "../test/helpers";

const sample = loadSample();
const data = { fileName: "f.xlsx", sheets: sample.sheets, profiled: sample };

describe("SessionStore", () => {
  it("creates and snapshots sessions", () => {
    const store = new SessionStore();
    const s = store.create(data);
    expect(store.snapshot(s)).toMatchObject({
      sessionId: s.id,
      fileName: "f.xlsx",
      activeSheet: "Sheet1",
      sheets: [{ name: "Sheet1", rows: 15, columns: 10 }],
      report: null,
      messages: [],
    });
  });

  it("expires sessions after the idle TTL, and use refreshes it", () => {
    let now = 0;
    const store = new SessionStore({ ttlMs: 100, now: () => now });
    const s = store.create(data);
    now = 90;
    expect(store.get(s.id)).toBeDefined();
    now = 180;
    expect(store.get(s.id)).toBeDefined();
    now = 300;
    expect(store.get(s.id)).toBeUndefined();
  });

  it("evicts the oldest session when full", () => {
    const store = new SessionStore({ maxSessions: 2 });
    const a = store.create(data);
    const b = store.create(data);
    const c = store.create(data);
    expect(store.get(a.id)).toBeUndefined();
    expect(store.get(b.id)).toBeDefined();
    expect(store.get(c.id)).toBeDefined();
  });

  it("caps chat history", () => {
    const store = new SessionStore({ maxMessages: 3 });
    const s = store.create(data);
    store.addMessages(s, ...["1", "2", "3", "4"].map((content) => ({ role: "user" as const, content })));
    expect(s.messages.map((m) => m.content)).toEqual(["2", "3", "4"]);
  });

  it("deletes", () => {
    const store = new SessionStore();
    const s = store.create(data);
    expect(store.delete(s.id)).toBe(true);
    expect(store.get(s.id)).toBeUndefined();
  });
});
