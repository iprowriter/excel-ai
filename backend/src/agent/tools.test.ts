import { describe, expect, it } from "vitest";
import { toJsonSchema } from "@langchain/core/utils/json_schema";
import { MAX_CHARTS, MAX_ROWS, schemas, Toolbox, toolDefinitions } from "./tools";
import { loadSample } from "../test/helpers";
import type { SheetProfile, TypedRow } from "../types";
import { profileColumn } from "../analysis/profile";

const { profile, table, rowNumbers } = loadSample();
const box = () => new Toolbox({ profile, table, rowNumbers });

function rowsOf(r: ReturnType<Toolbox["run"]>): TypedRow[] {
  expect(r.ok, r.summary).toBe(true);
  return (r.data as { rows: TypedRow[] }).rows;
}

describe("tool schemas", () => {
  it("avoid JSON Schema features Gemini's function calling rejects", () => {
    for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
      const json = JSON.stringify(toJsonSchema(schemas[name]));
      expect(json, name).not.toMatch(/"anyOf"|"oneOf"|"allOf"|"\$ref"|"const"|"null"/);
    }
  });

  it("are all exposed as tool definitions", () => {
    expect(toolDefinitions.map((t) => t.name).sort()).toEqual(Object.keys(schemas).sort());
  });
});

describe("aggregate", () => {
  it("answers 'which product has the best margin?' (spec 02)", () => {
    const r = box().run("aggregate", {
      groupBy: ["Product"],
      metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }],
      sortBy: "Net Profit ÷ Revenue",
      descending: true,
    });
    expect(rowsOf(r)[0]).toEqual({ Product: "Gamma", "Net Profit ÷ Revenue": 0.329 });
    expect(r.label).toBe("Net Profit ÷ Revenue by Product");
    expect(r.table?.formats["Net Profit ÷ Revenue"]).toBe("percent");
  });

  it("computes overall totals with no groupBy", () => {
    const r = box().run("aggregate", { groupBy: [], metrics: [{ column: "Revenue", fn: "sum" }, { column: "Units Sold", fn: "sum" }, { column: "Revenue", fn: "count" }] });
    expect(rowsOf(r)).toEqual([{ Revenue: 1098690, "Units Sold": 14610, Rows: 15 }]);
  });

  it("supports mean, median, min, max and filters", () => {
    const r = box().run("aggregate", {
      groupBy: ["Product"],
      metrics: [
        { column: "Revenue", fn: "mean" },
        { column: "Revenue", fn: "median" },
        { column: "Revenue", fn: "min" },
        { column: "Revenue", fn: "max" },
      ],
      filters: [{ column: "Product", op: "in", value: "beta|GAMMA" }],
      sortBy: "Product",
    });
    expect(rowsOf(r)).toEqual([
      { Product: "Beta", "Average Revenue": 77736, "Median Revenue": 77420, "Min Revenue": 67150, "Max Revenue": 88480 },
      { Product: "Gamma", "Average Revenue": 75852, "Median Revenue": 77400, "Min Revenue": 55470, "Max Revenue": 92880 },
    ]);
    expect(r.label).toContain("where Product in beta|GAMMA");
  });

  it("groups by two columns", () => {
    const r = box().run("aggregate", { groupBy: ["Month", "Product"], metrics: [{ column: "Revenue", fn: "sum" }] });
    expect(rowsOf(r)).toHaveLength(15);
  });

  it("rejects unknown columns with the list of real ones", () => {
    const r = box().run("aggregate", { groupBy: ["Country"], metrics: [{ column: "Revenue", fn: "sum" }] });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/Unknown column "Country"\. Columns are: Month, Product/);
  });

  it("rejects summing a text column, a ratio without denominator and a bad sortBy", () => {
    const b = box();
    expect(b.run("aggregate", { groupBy: [], metrics: [{ column: "Product", fn: "sum" }] }).summary).toMatch(/categorical/);
    expect(b.run("aggregate", { groupBy: [], metrics: [{ column: "Revenue", fn: "ratio" }] }).summary).toMatch(/denominator/);
    expect(b.run("aggregate", { groupBy: ["Product"], metrics: [{ column: "Revenue", fn: "sum" }], sortBy: "Nope" }).summary).toMatch(/sortBy/);
  });

  it("rejects arguments that don't match the schema", () => {
    const r = box().run("aggregate", { groupBy: "Product", metrics: [] });
    expect(r.ok).toBe(false);
    expect(r.summary).toMatch(/Invalid arguments: groupBy/);
  });

  it("caps rows at MAX_ROWS", () => {
    const rows: TypedRow[] = Array.from({ length: 120 }, (_, i) => ({ id: `id${i}`, v: i }));
    const p: SheetProfile = {
      sheetName: "S",
      headerRow: 1,
      rows: rows.length,
      columns: ["id", "v"],
      summary: { id: profileColumn("id", rows.map((r) => r.id)), v: profileColumn("v", rows.map((r) => r.v)) },
      quality: [],
      derived: [],
    };
    const r = new Toolbox({ profile: p, table: rows, rowNumbers: rows.map((_, i) => i + 2) }).run("aggregate", {
      groupBy: ["id"],
      metrics: [{ column: "v", fn: "sum" }],
    });
    expect(rowsOf(r)).toHaveLength(MAX_ROWS);
    expect(r.data).toMatchObject({ groups: 120, truncated: true });
  });
});

describe("time_series", () => {
  it("gives monthly revenue with change, and first-to-last growth", () => {
    const r = box().run("time_series", { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month" });
    expect(rowsOf(r).map((x) => x.Revenue)).toEqual([181420, 204620, 217540, 240250, 254860]);
    expect(rowsOf(r)[1]["Change %"]).toBe(12.8);
    expect((r.data as { series: Record<string, unknown>[] }).series[0]).toMatchObject({ first: "2026-01", last: "2026-05", changePct: 40.5 });
  });

  it("reports percentage-point change for ratios", () => {
    const r = box().run("time_series", { dateColumn: "Month", metric: { column: "Net Profit", fn: "ratio", denominator: "Revenue" }, granularity: "month" });
    expect((r.data as { series: Record<string, unknown>[] }).series[0]).toMatchObject({ firstValue: 0.2035, lastValue: 0.2898, changePts: 8.6 });
  });

  it("splits into series and buckets by quarter", () => {
    const split = box().run("time_series", { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month", splitBy: "Product" });
    expect(split.summary).toBe("5 periods × 3 series");
    const q = box().run("time_series", { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "quarter" });
    expect(rowsOf(q).map((x) => [x.period, x.Revenue])).toEqual([
      ["2026-Q1", 603580],
      ["2026-Q2", 495110],
    ]);
  });

  it("requires a date column", () => {
    const r = box().run("time_series", { dateColumn: "Product", metric: { column: "Revenue", fn: "sum" }, granularity: "month" });
    expect(r.summary).toMatch(/must be date/);
  });
});

describe("correlate, find_outliers, get_rows", () => {
  it("ranks correlations by strength", () => {
    const r = box().run("correlate", { columns: ["Revenue", "Net Profit", "Units Sold"] });
    expect((r.data as { pairs: unknown[] }).pairs[0]).toEqual({ a: "Revenue", b: "Net Profit", r: 0.714, n: 15 });
  });

  it("finds outliers within groups", () => {
    const r = box().run("find_outliers", { column: "Revenue", method: "iqr" });
    expect(r.summary).toBe("0 outliers");
    const z = box().run("find_outliers", { column: "Net Profit", method: "zscore", groupBy: "Product" });
    expect(z.ok).toBe(true);
  });

  it("filters, sorts and limits rows, with spreadsheet row numbers", () => {
    const r = box().run("get_rows", {
      filters: [{ column: "Product", op: "eq", value: "gamma" }, { column: "Revenue", op: "gte", value: "77400" }],
      columns: ["Month", "Revenue"],
      sortBy: "Revenue",
      descending: true,
      limit: 2,
    });
    expect(rowsOf(r)).toEqual([
      { Row: 20, Month: "2026-05", Revenue: 92880 },
      { Row: 16, Month: "2026-04", Revenue: 87720 },
    ]);
    expect(r.summary).toBe("2 of 3 rows");
  });

  it("explains a non-numeric value for a numeric filter", () => {
    const r = box().run("get_rows", { filters: [{ column: "Revenue", op: "gt", value: "lots" }] });
    expect(r.summary).toMatch(/must be a number/);
  });
});

describe("propose_chart", () => {
  it("pivots a split time series into one column per series", () => {
    const b = box();
    b.run("time_series", { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month", splitBy: "Product" });
    const r = b.run("propose_chart", { type: "line", title: "How is revenue trending?", source: "t1", x: "period", y: ["Revenue"], series: "Product" });
    expect(r.ok).toBe(true);
    expect(b.charts[0]).toMatchObject({ id: "chart-t2", source: "t1", sourceLabel: "Revenue by month × Product", y: ["Alpha", "Beta", "Gamma"] });
    expect(b.charts[0].data[0]).toEqual({ period: "2026-01", Alpha: 58800, Beta: 67150, Gamma: 55470 });
  });

  it("keeps the percent format of a ratio", () => {
    const b = box();
    b.run("aggregate", { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] });
    b.run("propose_chart", { type: "bar", title: "Margin by product", source: "t1", x: "Product", y: ["Net Profit ÷ Revenue"] });
    expect(b.charts[0].format).toBe("percent");
  });

  it("rejects unknown sources, non-table sources, missing columns and too many charts", () => {
    const b = box();
    expect(b.run("propose_chart", { type: "bar", title: "x", source: "t9", x: "a", y: ["b"] }).summary).toMatch(/No successful result/);
    b.run("correlate", { columns: ["Revenue", "COGS"] });
    expect(b.run("propose_chart", { type: "bar", title: "x", source: "t2", x: "a", y: ["b"] }).summary).toMatch(/not a table/);
    b.run("aggregate", { groupBy: ["Product"], metrics: [{ column: "Revenue", fn: "sum" }] });
    expect(b.run("propose_chart", { type: "bar", title: "x", source: "t4", x: "Product", y: ["COGS"] }).summary).toMatch(/has no column COGS/);
    for (let i = 0; i < MAX_CHARTS; i++) b.run("propose_chart", { type: "bar", title: `c${i}`, source: "t4", x: "Product", y: ["Revenue"] });
    expect(b.run("propose_chart", { type: "bar", title: "one more", source: "t4", x: "Product", y: ["Revenue"] }).summary).toMatch(/limit/);
  });
});

describe("Toolbox", () => {
  it("numbers results with its prefix and reports unknown tools", () => {
    const b = new Toolbox({ profile, table, rowNumbers }, "c2.");
    expect(b.nextId()).toBe("c2.1");
    const r = b.run("delete_everything", {});
    expect(r).toMatchObject({ id: "c2.1", ok: false, summary: 'Unknown tool "delete_everything".' });
    expect(b.callCount).toBe(1);
  });

  it("serialises results for the model with id and label", () => {
    const r = box().run("aggregate", { groupBy: [], metrics: [{ column: "Revenue", fn: "sum" }] });
    expect(JSON.parse(Toolbox.toModelContent(r))).toMatchObject({ id: "t1", label: "Revenue (overall)", rows: [{ Revenue: 1098690 }] });
  });
});

describe("propose_chart with series equal to x", () => {
  it("ignores the series instead of splitting every bar into its own series", async () => {
    const { profile, table, rowNumbers } = loadSample();
    const box = new Toolbox({ profile, table, rowNumbers });
    await box.run("aggregate", { groupBy: ["Product"], metrics: [{ column: "Revenue", fn: "sum" }] });
    const res = await box.run("propose_chart", { type: "bar", title: "Revenue by product?", source: "t1", x: "Product", y: ["Revenue"], series: "Product" });
    expect(res.ok).toBe(true);
    expect(res.chart?.y).toEqual(["Revenue"]);
    expect(res.chart?.data.every((r) => typeof r.Revenue === "number")).toBe(true);
  });
});
