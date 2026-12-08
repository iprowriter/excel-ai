import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ChartSpec } from "../types";
import { normalizeChart } from "../lib/charts";
import { formatAxis, formatValue } from "../lib/format";

/** Series colours differ in lightness as well as hue (docs/specs/04). */
const SERIES_COLORS = ["#1F6F5C", "#D08C2E", "#4C6FB3", "#8A4F9E", "#5B616B", "#B8443A", "#2E8FA3", "#7A6A2F"];

const axis = { stroke: "#8A9099", fontSize: 12, tickLine: false };

function Plot({ chart }: { chart: ChartSpec }) {
  const tick = (v: number) => formatAxis(v, chart.format);
  const tooltip = (v: unknown) => formatValue(typeof v === "number" ? v : null, chart.format);
  const common = { data: chart.data, margin: { top: 8, right: 12, bottom: 4, left: 4 } };
  const multi = chart.y.length > 1;

  switch (chart.type) {
    case "line":
      return (
        <LineChart {...common}>
          <CartesianGrid stroke="#ECECE8" vertical={false} />
          <XAxis dataKey={chart.x} {...axis} />
          <YAxis tickFormatter={tick} width={56} {...axis} />
          <Tooltip formatter={tooltip} />
          {multi && <Legend iconType="plainline" wrapperStyle={{ fontSize: 12 }} />}
          {chart.y.map((key, i) => (
            <Line key={key} type="monotone" dataKey={key} stroke={SERIES_COLORS[i % SERIES_COLORS.length]} strokeWidth={2.5} dot={{ r: 3 }} isAnimationActive={false} />
          ))}
        </LineChart>
      );
    case "bar":
    case "stacked-bar":
      return (
        <BarChart {...common}>
          <CartesianGrid stroke="#ECECE8" vertical={false} />
          <XAxis dataKey={chart.x} {...axis} />
          <YAxis tickFormatter={tick} width={56} {...axis} />
          <Tooltip formatter={tooltip} cursor={{ fill: "#F4F4F1" }} />
          {multi && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {chart.y.map((key, i) => (
            <Bar
              key={key}
              dataKey={key}
              fill={SERIES_COLORS[i % SERIES_COLORS.length]}
              stackId={chart.type === "stacked-bar" ? "stack" : undefined}
              radius={chart.type === "stacked-bar" ? 0 : [4, 4, 0, 0]}
              isAnimationActive={false}
            />
          ))}
        </BarChart>
      );
    case "scatter":
      return (
        <ScatterChart {...common}>
          <CartesianGrid stroke="#ECECE8" />
          <XAxis dataKey={chart.x} type="number" name={chart.x} tickFormatter={(v: number) => formatAxis(v)} {...axis} />
          <YAxis dataKey={chart.y[0]} type="number" name={chart.y[0]} tickFormatter={tick} width={56} {...axis} />
          <Tooltip formatter={tooltip} />
          <Scatter data={chart.data} fill={SERIES_COLORS[0]} isAnimationActive={false} />
        </ScatterChart>
      );
  }
}

/** One chart chosen by the agent, titled with its question, with its data as a table for screen readers and checking. */
export function ChartCard({ chart: spec }: { chart: ChartSpec }) {
  const chart = normalizeChart(spec);
  const columns = [chart.x, ...chart.y];
  return (
    <figure className="card chart">
      <figcaption className="chart__title">{chart.title}</figcaption>
      <div className="chart__plot" aria-hidden="true">
        <ResponsiveContainer width="100%" height={240}>
          <Plot chart={chart} />
        </ResponsiveContainer>
      </div>
      <details className="chart__data">
        <summary>Show data</summary>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                {columns.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {chart.data.map((row, i) => (
                <tr key={i}>
                  {columns.map((c, j) => (
                    <td key={c} className={j > 0 ? "num" : undefined}>
                      {j === 0 ? String(row[c] ?? "–") : formatValue(row[c], chart.format)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="source">from: {chart.sourceLabel}</p>
    </figure>
  );
}
