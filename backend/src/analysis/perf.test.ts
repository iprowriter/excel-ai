import { describe, expect, it } from "vitest";
import { parseWorkbook, pickSheet, readWorkbook } from "./parse";
import { profileSheet } from "./profile";
import { makeWorkbook } from "../test/helpers";

describe("performance (spec 01)", () => {
  it("profiles a 50k-cell workbook in under a second", () => {
    const products = ["Alpha", "Beta", "Gamma", "Delta"];
    const rows: unknown[][] = [["Date", "Product", "Region", "Units", "Price", "Revenue", "Cost", "Profit", "Margin", "Note"]];
    for (let i = 0; i < 5000; i++) {
      const units = 100 + ((i * 37) % 900);
      const price = 10 + (i % 7) * 5;
      const revenue = units * price;
      const cost = Math.round(revenue * (0.5 + ((i * 13) % 30) / 100));
      rows.push([
        `2026-${String((i % 12) + 1).padStart(2, "0")}-01`,
        products[i % 4],
        ["EU", "US", "APAC"][i % 3],
        units,
        price,
        revenue,
        cost,
        revenue - cost,
        (revenue - cost) / revenue,
        `note ${i}`,
      ]);
    }
    const buffer = makeWorkbook({ Data: rows });

    const t0 = performance.now();
    const profiled = profileSheet(pickSheet(parseWorkbook(readWorkbook(buffer))));
    const ms = performance.now() - t0;

    expect(profiled.profile.rows).toBe(5000);
    expect(profiled.profile.derived.map((d) => d.column)).toEqual(expect.arrayContaining(["Revenue", "Profit", "Margin"]));
    expect(ms).toBeLessThan(1000);
  });
});
