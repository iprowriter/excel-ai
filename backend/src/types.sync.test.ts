import path from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// AGENTS.md rule 4: the frontend mirrors these types. Everything after the header comment must match.
describe("src/types.ts", () => {
  it("mirrors backend/src/types.ts", () => {
    const body = (file: string) => readFileSync(file, "utf8").split("\n").slice(1).join("\n");
    expect(body(path.resolve(__dirname, "../../src/types.ts"))).toBe(body(path.resolve(__dirname, "types.ts")));
  });
});
