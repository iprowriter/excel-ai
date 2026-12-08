import { describe, expect, it } from "vitest";
import { parseNumber, profileColumn, quantile, toDate, toNumber, typeCell } from "./profile";
import { loadSample } from "../test/helpers";

describe("quantile", () => {
  it("interpolates like Excel QUARTILE.INC", () => {
    const sorted = [1, 2, 3, 4];
    expect(quantile(sorted, 0.5)).toBe(2.5);
    expect(quantile(sorted, 0.25)).toBe(1.75);
    expect(quantile(sorted, 0.75)).toBe(3.25);
  });

  it("handles one value and none", () => {
    expect(quantile([7], 0.5)).toBe(7);
    expect(quantile([], 0.5)).toBeNaN();
  });
});

describe("parseNumber", () => {
  it.each([
    ["0.217", 0.217, "number"],
    ["1,200", 1200, "number"],
    [" -3.5 ", -3.5, "number"],
    [".5", 0.5, "number"],
    ["12%", 0.12, "percent"],
    ["-4.5 %", -0.045, "percent"],
    ["€1,200", 1200, "currency"],
    ["$ 99.90", 99.9, "currency"],
    ["(350)", -350, "number"],
    ["($1,000)", -1000, "currency"],
  ])("parses %j", (input, value, format) => {
    const parsed = parseNumber(input);
    expect(parsed?.value).toBeCloseTo(value as number);
    expect(parsed?.format).toBe(format);
    expect(parsed?.fromText).toBe(true);
  });

  it.each(["12 apples", "2026-01", "", "1.2.3", "%", "--5", "."])("rejects %j", (input) => {
    expect(parseNumber(input)).toBeNull();
  });

  it("passes real numbers through and rejects NaN/Infinity", () => {
    expect(parseNumber(5)).toEqual({ value: 5, format: "number", fromText: false });
    expect(parseNumber(Infinity)).toBeNull();
    expect(toNumber(NaN)).toBeNull();
  });
});

describe("toDate", () => {
  it("parses ISO-like strings and Date cells", () => {
    expect(toDate("2026-01")).toBe("2026-01");
    expect(toDate("2026-01-31")).toBe("2026-01-31");
    expect(toDate("2026-01-31T10:00")).toBe("2026-01-31");
    expect(toDate(new Date("2026-03-04T00:00:00Z"))).toBe("2026-03-04");
    expect(toDate("Alpha")).toBeNull();
    expect(toDate("2026-13-45")).toBeNull();
  });
});

describe("profileColumn", () => {
  it("computes an even-length median", () => {
    const p = profileColumn("x", [1, 2, 3, 4]);
    expect(p.kind === "numeric" && p.median).toBe(2.5);
  });

  it("uses sample variance", () => {
    const p = profileColumn("x", [2, 4, 4, 4, 5, 5, 7, 9]);
    if (p.kind !== "numeric") throw new Error("expected numeric");
    expect(p.variance).toBeCloseTo(32 / 7);
    // Q1 4, Q3 5.5, so anything above 7.75 is an outlier.
    expect(p.outliers).toBe(1);
  });

  it("counts missing cells and ignores them in statistics", () => {
    const p = profileColumn("x", [10, null, "", 20]);
    if (p.kind !== "numeric") throw new Error("expected numeric");
    expect([p.missing, p.count, p.mean]).toEqual([2, 2, 15]);
  });

  it("treats a column as numeric only at ≥95% parseable", () => {
    const mostlyNumbers = [...Array.from({ length: 19 }, (_, i) => i), "n/a"];
    expect(profileColumn("x", mostlyNumbers).kind).toBe("numeric");
    expect(profileColumn("x", [1, 2, 3, "n/a"]).kind).toBe("categorical");
  });

  it("infers percent format from % text, and from the column name for fractions", () => {
    const fromText = profileColumn("Growth", ["10%", "12%", "8%"]);
    expect(fromText.kind === "numeric" && fromText.format).toBe("percent");
    const fromName = profileColumn("Profit Margin", [0.21, 0.3]);
    expect(fromName.kind === "numeric" && fromName.format).toBe("percent");
    const notPercent = profileColumn("Revenue", [0.21, 0.3]);
    expect(notPercent.kind === "numeric" && notPercent.format).toBe("number");
  });

  it("treats low-cardinality text as categorical with counts, sorted", () => {
    const p = profileColumn("region", ["EU", "US", "EU", "EU"]);
    if (p.kind !== "categorical") throw new Error("expected categorical");
    expect(p.topValues).toEqual([
      { value: "EU", count: 3 },
      { value: "US", count: 1 },
    ]);
  });

  it("treats high-cardinality text as free text", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `id-${i}`);
    const p = profileColumn("id", ids);
    expect(p.kind).toBe("text");
    expect(p.kind === "text" && p.sampleValues).toHaveLength(5);
  });

  it("treats an all-empty column as text with everything missing", () => {
    const p = profileColumn("blank", [null, "", null]);
    expect(p.kind).toBe("text");
    expect(p.missing).toBe(3);
  });
});

describe("typeCell", () => {
  it("converts to the column's type", () => {
    const num = profileColumn("n", ["1,000", 2]);
    expect(typeCell("1,000", num)).toBe(1000);
    expect(typeCell("", num)).toBeNull();
    const date = profileColumn("d", ["2026-01", "2026-02"]);
    expect(typeCell(new Date("2026-02-01T00:00:00Z"), date)).toBe("2026-02-01");
    const cat = profileColumn("c", [" a ", "b"]);
    expect(typeCell(" a ", cat)).toBe("a");
  });
});

describe("profileSheet on the sample workbook", () => {
  const { profile, table } = loadSample();

  it("detects column kinds", () => {
    const kinds = Object.fromEntries(Object.values(profile.summary).map((c) => [c.name, c.kind]));
    expect(kinds).toEqual({
      Month: "date",
      Product: "categorical",
      "Units Sold": "numeric",
      "Unit Price": "numeric",
      Revenue: "numeric",
      COGS: "numeric",
      "Operating Expenses": "numeric",
      "Net Profit": "numeric",
      "Profit Margin": "numeric",
      Region: "categorical",
    });
  });

  it("flags Profit Margin as numbers stored as text, formatted as percent", () => {
    const margin = profile.summary["Profit Margin"];
    if (margin.kind !== "numeric") throw new Error("expected numeric");
    expect(margin.coercedFromText).toBe(true);
    expect(margin.format).toBe("percent");
  });

  it("sums revenue exactly and skips the blank separator rows", () => {
    const revenue = profile.summary.Revenue;
    expect(revenue.kind === "numeric" && revenue.sum).toBe(1098690);
    expect(profile.rows).toBe(15);
    expect(table).toHaveLength(15);
  });

  it("produces typed rows", () => {
    expect(table[0]).toMatchObject({ Month: "2026-01", Product: "Alpha", Revenue: 58800, "Profit Margin": 0.217 });
  });
});
