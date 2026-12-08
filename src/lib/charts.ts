import type { ChartSpec } from "../types";

/**
 * Undoes a chart split by the same column as its x axis (bars of Revenue by Product, "series:
 * Product"): every row then holds one value in its own column, which draws thin bars in empty
 * slots. Collapses it back to one series. Older recordings contain such charts; the backend no
 * longer produces them.
 */
export function normalizeChart(chart: ChartSpec): ChartSpec {
  if (chart.type === "scatter" || chart.y.length < 2) return chart;
  const filled = (row: ChartSpec["data"][number]) => chart.y.filter((k) => row[k] !== null && row[k] !== undefined);
  const splitByX = chart.data.every((row) => {
    const keys = filled(row);
    return keys.length <= 1 && keys.every((k) => k === String(row[chart.x]));
  });
  if (!splitByX) return chart;
  const label = "Value";
  return {
    ...chart,
    y: [label],
    data: chart.data.map((row) => ({ [chart.x]: row[chart.x], [label]: row[String(row[chart.x])] ?? null })),
  };
}
