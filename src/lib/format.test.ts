import { describe, expect, it } from "vitest";
import { formatAxis, formatChange, formatValue, pluralize, readablePeriod } from "./format";

describe("formatValue", () => {
  it.each([
    [1098690, "number", "1,098,690"],
    [12.345, "number", "12.35"],
    [0.2537, "percent", "25.4%"],
    [1200, "currency", "1,200"],
    [null, "number", "–"],
    [Number.NaN, "number", "–"],
    ["Alpha", "number", "Alpha"],
  ] as const)("formats %j as %s → %s", (value, format, expected) => {
    expect(formatValue(value, format)).toBe(expected);
  });
});

describe("formatAxis", () => {
  it("uses compact numbers and whole percents", () => {
    expect(formatAxis(254860)).toBe("254.9K");
    expect(formatAxis(0.29, "percent")).toBe("29%");
    expect(formatAxis(12)).toBe("12");
  });
});

describe("formatChange", () => {
  it("shows direction, unit and period", () => {
    expect(formatChange({ value: 40.5, unit: "%", period: "Jan→May" })).toEqual({ text: "▲ 40.5% Jan → May", direction: "up" });
    expect(formatChange({ value: -8.6, unit: "pts", period: "" })).toEqual({ text: "▼ 8.6 pts", direction: "down" });
    expect(formatChange({ value: 0, unit: "", period: "" }).direction).toBe("flat");
  });
});

describe("pluralize", () => {
  it("handles one and many", () => {
    expect(pluralize(1, "row")).toBe("1 row");
    expect(pluralize(1500, "row")).toBe("1,500 rows");
  });
});

describe("readablePeriod", () => {
  it("turns ISO months from tool results into month names", () => {
    expect(readablePeriod("2025-01→2026-11")).toBe("Jan 2025 → Nov 2026");
    expect(readablePeriod("2026-03-01")).toBe("Mar 2026");
    expect(readablePeriod("Jan→May")).toBe("Jan → May");
    expect(readablePeriod("Q1 2026")).toBe("Q1 2026");
    expect(formatChange({ value: 134.6, unit: "%", period: "2025-01→2026-11" }).text).toBe("▲ 134.6% Jan 2025 → Nov 2026");
  });
});
