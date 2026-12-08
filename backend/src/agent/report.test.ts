import { describe, expect, it } from "vitest";
import { assembleReport, checkKpis, fallbackReport, parseModelReport } from "./report";
import { Toolbox } from "./tools";
import { loadSample, reportJson } from "../test/helpers";

const { profile, table, rowNumbers } = loadSample();

function exploredToolbox() {
  const b = new Toolbox({ profile, table, rowNumbers });
  b.run("aggregate", { groupBy: [], metrics: [{ column: "Revenue", fn: "sum" }] }); // t1
  b.run("time_series", { dateColumn: "Month", metric: { column: "Revenue", fn: "sum" }, granularity: "month" }); // t2
  b.run("aggregate", { groupBy: ["Product"], metrics: [{ column: "Net Profit", fn: "ratio", denominator: "Revenue" }] }); // t3
  b.run("propose_chart", { type: "bar", title: "Margin by product", source: "t3", x: "Product", y: ["Net Profit ÷ Revenue"] }); // t4
  return b;
}

describe("parseModelReport", () => {
  it("accepts a valid report and fills defaults", () => {
    const out = parseModelReport(`\`\`\`json\n${reportJson({ recommendations: undefined })}\n\`\`\``);
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.report.recommendations).toEqual([]);
  });

  it("coerces unknown insight kinds instead of failing", () => {
    const out = parseModelReport(reportJson({ insights: [{ title: "t", body: "b", kind: "weird", severity: "?", evidence: [] }] }));
    expect(out.ok && out.report.insights[0]).toMatchObject({ kind: "trend", severity: "info" });
  });

  it("explains what is wrong", () => {
    const out = parseModelReport(JSON.stringify({ summary: "x" }));
    expect(out).toEqual({ ok: false, error: expect.stringContaining("headline") });
    expect(parseModelReport("not json").ok).toBe(false);
  });
});

describe("checkKpis", () => {
  const b = exploredToolbox();

  it("keeps a KPI whose value appears in its evidence", () => {
    const { kept } = checkKpis([{ label: "Revenue", value: 1098690, format: "number", evidence: ["t1"] }], b.results);
    expect(kept).toHaveLength(1);
  });

  it("drops a KPI with a hallucinated value or no evidence", () => {
    const { kept, dropped } = checkKpis(
      [
        { label: "Revenue", value: 1200000, format: "number", evidence: ["t1"] },
        { label: "Profit", value: 278690, format: "number", evidence: [] },
        { label: "Ghost", value: 1, format: "number", evidence: ["t99"] },
      ],
      b.results
    );
    expect(kept).toEqual([]);
    expect(dropped.map((d) => d.reason)).toEqual([
      expect.stringContaining("not found in t1"),
      "cites no successful tool result",
      "cites no successful tool result",
    ]);
  });

  it("normalises percent values written as 32.9 and tolerates rounding", () => {
    const { kept } = checkKpis([{ label: "Gamma margin", value: 32.9, format: "percent", evidence: ["t3"] }], b.results);
    expect(kept[0].value).toBeCloseTo(0.329);
  });

  it("removes an unverifiable change but keeps the KPI", () => {
    const { kept } = checkKpis(
      [
        { label: "Revenue", value: 1098690, format: "number", change: { value: 40.5, unit: "%", period: "Jan→May" }, evidence: ["t1", "t2"] },
        { label: "Revenue", value: 1098690, format: "number", change: { value: 99, unit: "%", period: "?" }, evidence: ["t1", "t2"] },
      ],
      b.results
    );
    expect(kept[0].change?.value).toBe(40.5);
    expect(kept[1].change).toBeUndefined();
  });
});

describe("assembleReport", () => {
  it("attaches charts and the sources that were cited", () => {
    const b = exploredToolbox();
    const parsed = parseModelReport(reportJson());
    if (!parsed.ok) throw new Error(parsed.error);
    const { report } = assembleReport(parsed.report, b.results, b.charts);
    expect(report.charts).toHaveLength(1);
    expect(report.sources.map((s) => s.id).sort()).toEqual(["t1", "t2", "t3"]);
    expect(report.fallback).toBe(false);
  });

  it("strips evidence ids that don't exist", () => {
    const b = exploredToolbox();
    const parsed = parseModelReport(reportJson({ recommendations: [{ text: "x", evidence: ["t3", "made-up"] }] }));
    if (!parsed.ok) throw new Error(parsed.error);
    expect(assembleReport(parsed.report, b.results, []).report.recommendations[0].evidence).toEqual(["t3"]);
  });
});

describe("fallbackReport", () => {
  it("summarises the profile and turns quality issues into insights", () => {
    const r = fallbackReport(profile);
    expect(r.fallback).toBe(true);
    expect(r.headline).toContain("15 rows and 10 columns");
    expect(r.insights.length).toBe(profile.quality.length);
    expect(r.insights.every((i) => i.kind === "quality")).toBe(true);
  });
});
