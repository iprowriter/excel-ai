import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { indexedDbStore, MAX_RECENT, memoryStore, type StoredUpload } from "./recentStore";

const upload = (id: string, at: number): StoredUpload => ({
  id,
  fileName: `${id}.xlsx`,
  size: 3,
  at,
  sessionId: `s-${id}`,
  file: new Uint8Array([1, 2, 3]).buffer,
  saved: { report: null, messages: [{ role: "user", content: "hi" }], suggestions: [] },
});

describe.each([
  ["IndexedDB", () => indexedDbStore(indexedDB)],
  ["memory", () => memoryStore()],
])("%s recent store", (_name, make) => {
  it("stores files with their saved analysis, newest first, and lists them without the file", async () => {
    const store = make();
    await store.clear();
    await store.put(upload("a", 1));
    await store.put(upload("b", 2));
    expect((await store.list()).map((u) => u.id)).toEqual(["b", "a"]);
    expect(await store.list()).toEqual([expect.not.objectContaining({ file: expect.anything() }), expect.anything()]);
    const a = await store.get("a");
    expect(new Uint8Array(a!.file)).toEqual(new Uint8Array([1, 2, 3]));
    expect(a!.saved.messages).toHaveLength(1);
  });

  it(`keeps only the ${MAX_RECENT} most recent, and removes on request`, async () => {
    const store = make();
    await store.clear();
    for (let i = 0; i < MAX_RECENT + 2; i++) await store.put(upload(`u${i}`, i));
    const ids = (await store.list()).map((u) => u.id);
    expect(ids).toHaveLength(MAX_RECENT);
    expect(ids).not.toContain("u0");
    await store.remove("u9");
    expect(await store.get("u9")).toBeUndefined();
    await store.clear();
    expect(await store.list()).toEqual([]);
  });
});
