import { describe, expect, it } from "vitest";
import { detectHeaderRow, parseWorkbook, pickSheet, readWorkbook, WorkbookError } from "./parse";
import { makeWorkbook, sampleBuffer } from "../test/helpers";

const parse = (sheets: Record<string, unknown[][]>, merges = {}) => parseWorkbook(readWorkbook(makeWorkbook(sheets, merges)));

describe("readWorkbook", () => {
  it("rejects bytes that aren't a workbook", () => {
    expect(() => readWorkbook(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2]))).toThrow(WorkbookError);
  });
});

describe("detectHeaderRow", () => {
  it("picks the first text row followed by data", () => {
    const aoa = [["Q1 Financials", null, null], [null, null, null], ["Product", "Units", "Revenue"], ["A", 1, 10]];
    expect(detectHeaderRow(aoa, 3)).toBe(2);
  });

  it("falls back to the first non-blank row when everything is text", () => {
    const aoa = [[null], ["Name", "City"], ["Ann", "Berlin"]];
    expect(detectHeaderRow(aoa, 2)).toBe(1);
  });
});

describe("parseSheet", () => {
  it("skips title rows above the header and notes it", () => {
    const [sheet] = parse({
      Data: [["Q1 Financials"], [], ["Product", "Units", "Revenue"], ["A", 1, 10], ["B", 2, 20]],
    });
    expect(sheet.headers).toEqual(["Product", "Units", "Revenue"]);
    expect(sheet.headerRow).toBe(3);
    expect(sheet.rows).toHaveLength(2);
    expect(sheet.rowNumbers).toEqual([4, 5]);
    expect(sheet.notes[0]).toMatchObject({ kind: "title-rows" });
    expect(sheet.notes[0].message).toContain("Q1 Financials");
  });

  it("names empty and duplicate headers", () => {
    const [sheet] = parse({ S: [["Revenue", null, "Revenue"], [1, 2, 3]] });
    expect(sheet.headers).toEqual(["Revenue", "Column 2", "Revenue (2)"]);
  });

  it("keeps columns that are blank in the first data row", () => {
    const [sheet] = parse({ S: [["a", "b"], [1, null], [2, 3]] });
    expect(sheet.rows[0]).toEqual({ a: 1, b: null });
  });

  it("excludes a final totals row", () => {
    const [sheet] = parse({ S: [["Product", "Revenue"], ["A", 10], ["B", 20], ["Grand Total", 30]] });
    expect(sheet.rows.map((r) => r.Product)).toEqual(["A", "B"]);
    expect(sheet.notes).toContainEqual(expect.objectContaining({ kind: "totals-row", rows: [4] }));
  });

  it("does not treat a product called 'Totally' as a totals row", () => {
    const [sheet] = parse({ S: [["Product", "Revenue"], ["A", 10], ["Totally", 20]] });
    expect(sheet.rows).toHaveLength(2);
  });

  it("unmerges data cells by copying the value", () => {
    const [sheet] = parse(
      { S: [["Region", "Product", "Revenue"], ["Europe", "A", 10], [null, "B", 20], ["Asia", "C", 5]] },
      { S: [{ s: { r: 1, c: 0 }, e: { r: 2, c: 0 } }] }
    );
    expect(sheet.rows.map((r) => r.Region)).toEqual(["Europe", "Europe", "Asia"]);
    expect(sheet.notes).toContainEqual(expect.objectContaining({ kind: "merged-cells" }));
  });

  it("does not let a merged title look like a header", () => {
    const [sheet] = parse(
      { S: [["Quarterly report", null, null], ["Product", "Units", "Revenue"], ["A", 1, 10]] },
      { S: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }] }
    );
    expect(sheet.headers).toEqual(["Product", "Units", "Revenue"]);
  });

  it("returns an empty table for an empty sheet", () => {
    const [sheet] = parse({ Empty: [] });
    expect(sheet.rows).toEqual([]);
  });

  it("uses spreadsheet row numbers for the sample, which has blank separator rows", () => {
    const [sheet] = parseWorkbook(readWorkbook(sampleBuffer()));
    expect(sheet.rows).toHaveLength(15);
    expect(sheet.rowNumbers.slice(0, 4)).toEqual([2, 3, 4, 6]);
  });
});

describe("pickSheet", () => {
  const sheets = parse({ Empty: [], Sales: [["a"], [1]], Costs: [["b"], [2]] });

  it("defaults to the first sheet with data", () => {
    expect(pickSheet(sheets).name).toBe("Sales");
  });

  it("picks a requested sheet", () => {
    expect(pickSheet(sheets, "Costs").name).toBe("Costs");
  });

  it("explains a missing or empty sheet", () => {
    expect(() => pickSheet(sheets, "Nope")).toThrow(/no sheet named "Nope"/);
    expect(() => pickSheet(sheets, "Empty")).toThrow(/is empty/);
    expect(() => pickSheet(parse({ A: [] }))).toThrow(/Every sheet/);
  });
});
