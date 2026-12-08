import { History } from "lucide-react";
import type { Insight, Kpi, Report, Source } from "../types";
import { formatChange, formatValue } from "../lib/format";
import { ChartCard } from "./ChartCard";

function sourceLabel(sources: Source[], ids: string[]): string | null {
  const labels = ids.map((id) => sources.find((s) => s.id === id)?.label).filter(Boolean);
  return labels.length ? labels.join(" · ") : null;
}

export function KpiTile({ kpi, sources }: { kpi: Kpi; sources: Source[] }) {
  const change = kpi.change ? formatChange(kpi.change) : null;
  const from = sourceLabel(sources, kpi.evidence);
  return (
    <div className="card kpi">
      <span className="kpi__label">{kpi.label}</span>
      <span className="kpi__value num">{formatValue(kpi.value, kpi.format)}</span>
      {change && <span className={`kpi__change kpi__change--${change.direction} num`}>{change.text}</span>}
      {from && <span className="source">from: {from}</span>}
    </div>
  );
}

const KIND_LABEL: Record<Insight["kind"], string> = { trend: "Trend", comparison: "Comparison", anomaly: "Anomaly", quality: "Quality" };
const SEVERITY_LABEL: Record<Insight["severity"], string> = { info: "Info", watch: "Watch", risk: "Risk" };

export function InsightItem({ insight, sources }: { insight: Insight; sources: Source[] }) {
  const from = sourceLabel(sources, insight.evidence);
  return (
    <li className="insight">
      <span className={`tag tag--kind-${insight.kind}`}>{KIND_LABEL[insight.kind]}</span>
      <div className="insight__body">
        <span className="insight__title">
          {insight.title}
          {insight.severity !== "info" && <span className={`tag tag--${insight.severity} insight__severity`}>{SEVERITY_LABEL[insight.severity]}</span>}
        </span>
        <span className="insight__text num">{insight.body}</span>
        {from && <span className="source">from: {from}</span>}
      </div>
    </li>
  );
}

function recordedDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function ReportView({ report, period, onRunLive }: { report: Report; period?: string; onRunLive?: () => void }) {
  return (
    <div className="report">
      <section className="report__lede">
        <p className="label">Executive summary{period ? ` · ${period}` : ""}</p>
        <h1 className="headline">{report.headline}</h1>
        <p className="summary">{report.summary}</p>
        {report.recorded && (
          <p className="recorded">
            <History size={14} aria-hidden="true" />
            <span>
              Replay of a recorded run · {recordedDate(report.recorded.recordedAt)} · {report.recorded.model}
            </span>
            {onRunLive && (
              <button type="button" className="link-button" onClick={() => onRunLive()}>
                Run it live
              </button>
            )}
          </p>
        )}
      </section>

      {report.kpis.length > 0 && (
        <section className="kpis" aria-label="Key figures">
          {report.kpis.map((k, i) => (
            <KpiTile key={i} kpi={k} sources={report.sources} />
          ))}
        </section>
      )}

      {report.charts.length > 0 && (
        <section className="charts" aria-label="Charts">
          {report.charts.map((c) => (
            <ChartCard key={c.id} chart={c} />
          ))}
        </section>
      )}

      {report.insights.length > 0 && (
        <section className="card section" aria-labelledby="insights-h">
          <h2 id="insights-h" className="section__title">
            Insights
          </h2>
          <ul className="insights">
            {report.insights.map((ins, i) => (
              <InsightItem key={i} insight={ins} sources={report.sources} />
            ))}
          </ul>
        </section>
      )}

      {report.recommendations.length > 0 && (
        <section className="card section" aria-labelledby="recs-h">
          <h2 id="recs-h" className="section__title">
            Recommendations
          </h2>
          <ol className="recs">
            {report.recommendations.map((r, i) => (
              <li key={i}>{r.text}</li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
