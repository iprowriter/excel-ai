import { describe, expect, it } from "vitest";
import { normalizeChart } from "./charts";
import { chart } from "../test/fixtures";
import type { ChartSpec } from "../types";

describe("normalizeChart", () => {
  it("collapses a chart split by its own x column into one series", () => {
    const split: ChartSpec = {
      ...chart,
      y: ["Gamma", "Alpha", "Beta"],
      data: [
        { Product: "Gamma", Gamma: 124760, Alpha: null, Beta: null },
        { Product: "Alpha", Alpha: 81750 },
        { Product: "Beta", Beta: 72180 },
      ],
    };
    expect(normalizeChart(split)).toMatchObject({
      y: ["Value"],
      data: [
        { Product: "Gamma", Value: 124760 },
        { Product: "Alpha", Value: 81750 },
        { Product: "Beta", Value: 72180 },
      ],
    });
  });

  it("leaves real multi-series and single-series charts alone", () => {
    const multi = { ...chart, type: "line" as const, x: "Month", y: ["North", "South"], data: [{ Month: "2026-01", North: 1, South: 2 }] };
    expect(normalizeChart(multi)).toBe(multi);
    expect(normalizeChart(chart)).toBe(chart);
  });
});
