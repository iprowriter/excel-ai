import { describe, expect, it } from "vitest";
import { extractJsonObject, normalizeContent, parseStringArray } from "./text";

describe("normalizeContent", () => {
  it("keeps text and drops thinking parts", () => {
    expect(normalizeContent("hi")).toBe("hi");
    expect(normalizeContent([{ type: "thinking", thinking: "hmm" }, { type: "text", text: "Hello" }, " there"])).toBe("Hello there");
    expect(normalizeContent(undefined)).toBe("");
  });
});

describe("parseStringArray", () => {
  it("reads a fenced array and caps it", () => {
    expect(parseStringArray('Sure!\n```json\n["a", "b", "c", "d"]\n```')).toEqual(["a", "b", "c"]);
  });

  it("returns [] for junk and drops non-strings", () => {
    expect(parseStringArray("no array here")).toEqual([]);
    expect(parseStringArray("[1, 2")).toEqual([]);
    expect(parseStringArray('["ok", 3, " "]')).toEqual(["ok"]);
  });
});

describe("extractJsonObject", () => {
  it("handles fences and surrounding prose", () => {
    expect(extractJsonObject('Here you go:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(extractJsonObject('Report: {"a": {"b": 2}} done')).toEqual({ a: { b: 2 } });
  });

  it("throws without an object", () => {
    expect(() => extractJsonObject("nothing")).toThrow(/No JSON object/);
  });
});
