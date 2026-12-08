import { describe, expect, it } from "vitest";
import { findDependencies, findDerivedColumns, findQualityIssues } from "./quality";
import { profileColumn } from "./profile";
import { loadSample } from "../test/helpers";
import type { ColumnProfile, TypedRow } from "../types";

function profileOf(table: TypedRow[]): Record<string, ColumnProfile> {
  const cols = Object.keys(table[0]);
  return Object.fromEntries(cols.map((c) => [c, profileColumn(c, table.map((r) => r[c]))]));
}

describe("quality checks on the sample", () => {
  const { profile } = loadSample();

  it("finds the three issues from spec 01", () => {
    const kinds = profile.quality.map((q) => q.kind);
    expect(kinds).toEqual(expect.arrayContaining(["text-numbers", "dependency", "derived-mismatch"]));
    const dep = profile.quality.find((q) => q.kind === "dependency")!;
    expect(dep.columns).toEqual(["Product", "Region"]);
    expect(dep.severity).toBe("watch");
    const mismatch = profile.quality.find((q) => q.kind === "derived-mismatch")!;
    expect(mismatch.rows).toEqual([2, 3, 8, 20]);
    expect(mismatch.message).toContain("4 of 15");
  });

  it("finds the derived columns with the right direction", () => {
    expect(profile.derived).toEqual([
      { column: "Revenue", formula: "Units Sold × Unit Price", inputs: ["Units Sold", "Unit Price"], exact: true },
      { column: "Net Profit", formula: "Revenue − COGS − Operating Expenses", inputs: ["Revenue", "COGS", "Operating Expenses"], exact: true },
      { column: "Profit Margin", formula: "Net Profit ÷ Revenue", inputs: ["Net Profit", "Revenue"], exact: false },
    ]);
  });
});

describe("findDerivedColumns", () => {
  it("ignores relations seen in fewer than 5 rows", () => {
    const table = [1, 2, 3].map((a) => ({ a, b: a * 2, c: a * 2 * a }));
    expect(findDerivedColumns(["a", "b", "c"], table)).toEqual([]);
  });

  it("detects a truncated ratio and lists the rows that differ from rounding", () => {
    const pairs = [[2, 3], [1, 3], [5, 6], [1, 6], [7, 9], [4, 7]];
    const table = pairs.map(([num, den]) => ({ num, den, ratio: Math.trunc((num / den) * 100) / 100 }));
    const [rel] = findDerivedColumns(["num", "den", "ratio"], table);
    expect(rel).toMatchObject({ target: "ratio", formula: "num ÷ den", exact: false, truncated: true, decimals: 2 });
    // 2/3, 1/6 and 7/9 round up but were truncated.
    expect(rel.mismatches).toEqual([0, 3, 4]);
  });

  it("does not match unrelated random columns", () => {
    const table = Array.from({ length: 30 }, (_, i) => ({ a: (i * 7919) % 101, b: (i * 104729) % 97, c: (i * 1299709) % 89 }));
    expect(findDerivedColumns(["a", "b", "c"], table)).toEqual([]);
  });
});

describe("findDependencies", () => {
  it("reports a one-way dependency as info", () => {
    const table = [
      { City: "Berlin", Country: "DE" },
      { City: "Munich", Country: "DE" },
      { City: "Paris", Country: "FR" },
      { City: "Lyon", Country: "FR" },
      { City: "Berlin", Country: "DE" },
      { City: "Paris", Country: "FR" },
      { City: "Munich", Country: "DE" },
      { City: "Lyon", Country: "FR" },
    ];
    const issues = findDependencies(["City", "Country"], profileOf(table), table);
    expect(issues).toEqual([expect.objectContaining({ severity: "info", columns: ["City", "Country"] })]);
  });

  it("stays quiet when values vary independently", () => {
    const table = [
      { A: "x", B: "p" },
      { A: "x", B: "q" },
      { A: "y", B: "p" },
      { A: "y", B: "q" },
    ];
    expect(findDependencies(["A", "B"], profileOf(table), table)).toEqual([]);
  });
});

describe("findQualityIssues", () => {
  it("flags columns with more than 5% missing and constant columns", () => {
    const table: TypedRow[] = Array.from({ length: 20 }, (_, i) => ({ v: i < 18 ? i : null, k: "same" }));
    const { issues } = findQualityIssues(["v", "k"], profileOf(table), table, table.map((_, i) => i + 2));
    expect(issues).toContainEqual(expect.objectContaining({ kind: "missing", columns: ["v"], rows: [20, 21] }));
    expect(issues).toContainEqual(expect.objectContaining({ kind: "constant", columns: ["k"] }));
  });
});
