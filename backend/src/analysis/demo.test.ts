import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseWorkbook, pickSheet, readWorkbook } from "./parse";
import { profileSheet, toDate } from "./profile";
import { findDerivedColumns, findQualityIssues } from "./quality";
import { DEMO_PATH } from "../test/helpers";
import type { TypedRow } from "../types";

// The demo workbook opens on every first visit, so it must keep showing every feature.
// Regenerate it with `npm run make:demo`; these tests say what it has to contain.
describe("demo workbook (public/sample-sales-2025-2026.xlsx)", () => {
  const sheets = parseWorkbook(readWorkbook(readFileSync(DEMO_PATH)));
  const sales = profileSheet(pickSheet(sheets));
  const { profile } = sales;
  const kinds = profile.quality.map((q) => q.kind);
  const sheetNotes = pickSheet(sheets).notes.map((n) => n.kind);

  it("has two sheets and opens on Sales", () => {
    expect(sheets.map((s) => s.name)).toEqual(["Sales", "Marketing"]);
    expect(profile.sheetName).toBe("Sales");
  });

  it("skips the title rows and the totals row", () => {
    expect(profile.headerRow).toBe(4);
    expect(sheetNotes).toEqual(expect.arrayContaining(["title-rows", "totals-row"]));
    expect(profile.rows).toBe(448);
  });

  it("reads real date cells as calendar months, Jan 2025 – Nov 2026", () => {
    expect(profile.summary.Month).toMatchObject({ kind: "date", min: "2025-01-01", max: "2026-11-01" });
    expect(new Set(sales.table.map((r) => r.Month)).size).toBe(23);
  });

  it("converts currency and percent text", () => {
    expect(profile.summary["Unit Price"]).toMatchObject({ kind: "numeric", format: "currency", coercedFromText: true });
    expect(profile.summary["Profit Margin"]).toMatchObject({ kind: "numeric", format: "percent", coercedFromText: true });
  });

  it("finds the formulas and the stale margins", () => {
    expect(profile.derived.map((d) => `${d.column} = ${d.formula}`)).toEqual([
      "Revenue = Units Sold × Unit Price",
      "Net Profit = Revenue − COGS − Marketing Spend",
      "Profit Margin = Net Profit ÷ Revenue",
    ]);
    const stale = profile.quality.find((q) => q.kind === "derived-mismatch");
    expect(stale).toMatchObject({ severity: "watch", columns: ["Profit Margin", "Net Profit", "Revenue"] });
    expect(stale?.rows).toHaveLength(6);
  });

  it("flags dependencies, missing ratings and the constant currency", () => {
    expect(kinds).toEqual(expect.arrayContaining(["text-numbers", "missing", "constant", "dependency"]));
    expect(profile.quality.find((q) => q.kind === "dependency" && q.severity === "watch")?.columns).toEqual(["Region", "Regional Manager"]);
  });

  it("contains the planted outlier: an extra zero on Hydro Bottle units, South, Feb 2026", () => {
    const row = sales.table.find((r) => r.Product === "Hydro Bottle" && r.Region === "South" && r.Month === "2026-02-01");
    const others = sales.table.filter((r) => r.Product === "Hydro Bottle" && r !== row).map((r) => r["Units Sold"] as number);
    expect(row!["Units Sold"] as number).toBeGreaterThan(3 * Math.max(...others));
  });

  it("has a Marketing sheet with spend and conversions", () => {
    const marketing = profileSheet(pickSheet(sheets, "Marketing")).profile;
    expect(marketing.rows).toBe(92);
    expect(marketing.columns).toEqual(expect.arrayContaining(["Channel", "Spend", "Clicks", "Conversions"]));
  });
});

describe("toDate", () => {
  it("uses the local calendar day of a date cell (SheetJS returns local midnight)", () => {
    expect(toDate(new Date(2025, 0, 1))).toBe("2025-01-01");
    expect(toDate(new Date(2026, 10, 30))).toBe("2026-11-30");
  });
});

describe("formulas with a few broken rows", () => {
  const table = (n: number, broken: number[]): TypedRow[] =>
    Array.from({ length: n }, (_, i) => {
      const units = 10 + i;
      const price = 3 + (i % 7);
      return { Units: units, Price: price, Revenue: broken.includes(i) ? units * price + 500 : units * price };
    });

  it("are still found on larger tables, with the broken rows reported", () => {
    const [rel] = findDerivedColumns(["Units", "Price", "Revenue"], table(100, [4, 60]));
    expect(rel).toMatchObject({ target: "Revenue", formula: "Units × Price", exact: true, broken: [4, 60] });
    const { issues } = findQualityIssues(
      ["Units", "Price", "Revenue"],
      Object.fromEntries(["Units", "Price", "Revenue"].map((c) => [c, { name: c, kind: "numeric", count: 100, missing: 0 }])) as never,
      table(100, [4, 60]),
      Array.from({ length: 100 }, (_, i) => i + 2)
    );
    expect(issues.find((i) => i.kind === "derived-mismatch")).toMatchObject({ severity: "watch", rows: [6, 62] });
  });

  it("are not claimed when more than 2% of rows break them, or on small tables", () => {
    expect(findDerivedColumns(["Units", "Price", "Revenue"], table(100, [1, 2, 3]))).toEqual([]);
    expect(findDerivedColumns(["Units", "Price", "Revenue"], table(30, [4]))).toEqual([]);
  });
});
