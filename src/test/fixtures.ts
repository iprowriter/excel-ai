import type { ChartSpec, Report, SessionSnapshot, SheetProfile, StreamEvent } from "../types";

export const profile: SheetProfile = {
  sheetName: "Sheet1",
  headerRow: 1,
  rows: 15,
  columns: ["Month", "Product", "Revenue", "Profit Margin"],
  summary: {
    Month: { name: "Month", kind: "date", count: 15, missing: 0, min: "2026-01", max: "2026-05", uniqueCount: 5 },
    Product: {
      name: "Product",
      kind: "categorical",
      count: 15,
      missing: 0,
      uniqueCount: 3,
      topValues: [
        { value: "Alpha", count: 5 },
        { value: "Beta", count: 5 },
        { value: "Gamma", count: 5 },
      ],
    },
    Revenue: {
      name: "Revenue",
      kind: "numeric",
      format: "number",
      count: 15,
      missing: 0,
      sum: 1098690,
      mean: 73246,
      median: 72680,
      min: 55470,
      max: 92880,
      range: 37410,
      variance: 1,
      stdDev: 1,
      q1: 1,
      q3: 1,
      iqr: 1,
      outliers: 0,
      coercedFromText: false,
    },
    "Profit Margin": {
      name: "Profit Margin",
      kind: "numeric",
      format: "percent",
      count: 15,
      missing: 0,
      sum: 3.746,
      mean: 0.2497,
      median: 0.244,
      min: 0.143,
      max: 0.367,
      range: 0.224,
      variance: 0.0045,
      stdDev: 0.067,
      q1: 0.21,
      q3: 0.28,
      iqr: 0.07,
      outliers: 0,
      coercedFromText: true,
    },
  },
  quality: [
    { kind: "dependency", severity: "watch", columns: ["Product", "Region"], message: "Product and Region match one-to-one, so their effects can't be separated." },
    { kind: "text-numbers", severity: "info", columns: ["Profit Margin"], message: "Profit Margin holds numbers stored as text." },
  ],
  derived: [{ column: "Profit Margin", formula: "Net Profit ÷ Revenue", inputs: ["Net Profit", "Revenue"], exact: false }],
};

export const chart: ChartSpec = {
  id: "chart-t4",
  type: "bar",
  title: "Which product drives profit?",
  source: "t3",
  sourceLabel: "Net Profit by Product",
  x: "Product",
  y: ["Net Profit"],
  format: "number",
  data: [
    { Product: "Gamma", "Net Profit": 124760 },
    { Product: "Alpha", "Net Profit": 81750 },
    { Product: "Beta", "Net Profit": 72180 },
  ],
};

export const report: Report = {
  headline: "Revenue grew 40.5% from January to May.",
  summary: "Gamma earns the most profit.",
  kpis: [
    { label: "Revenue", value: 1098690, format: "number", change: { value: 40.5, unit: "%", period: "Jan→May" }, evidence: ["t1"] },
    { label: "Net margin", value: 0.2537, format: "percent", change: { value: 8.6, unit: "pts", period: "Jan→May" }, evidence: ["t2"] },
  ],
  insights: [{ title: "Gamma is the growth engine", body: "Revenue up 67.4%.", kind: "trend", severity: "info", evidence: ["t1"] }],
  recommendations: [{ text: "Review Beta's cost of goods.", evidence: [] }],
  charts: [chart],
  sources: [
    { id: "t1", label: "Revenue by month" },
    { id: "t2", label: "Net Profit ÷ Revenue by month" },
    { id: "t3", label: "Net Profit by Product" },
  ],
  fallback: false,
};

export const snapshot: SessionSnapshot = {
  sessionId: "s-1",
  fileName: "financial_analysis_2026.xlsx",
  sheets: [{ name: "Sheet1", rows: 15, columns: 4 }],
  activeSheet: "Sheet1",
  profile,
  report,
  messages: [],
  suggestions: ["Which product has the best margin?"],
};

export function sse(events: StreamEvent[]): string {
  return events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
}

export const analysisEvents: StreamEvent[] = [
  { event: "session", data: { sessionId: "s-1", fileName: "financial_analysis_2026.xlsx", sheets: snapshot.sheets, activeSheet: "Sheet1" } },
  { event: "profile", data: profile },
  { event: "step", data: { id: "t1", tool: "time_series", label: "Building a time series…", state: "start" } },
  { event: "step", data: { id: "t1", tool: "time_series", label: "Revenue by month", state: "end", summary: "5 periods" } },
  { event: "chart", data: chart },
  { event: "report", data: report },
  { event: "done", data: { ms: 1200, toolCalls: 1 } },
];

/** A fetch Response streaming the given text in small pieces, like a real network. */
export function streamResponse(body: string, init: ResponseInit = {}): Response {
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 37) controller.enqueue(bytes.slice(i, i + 37));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" }, ...init });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
