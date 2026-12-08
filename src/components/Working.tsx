import type { ChartSpec } from "../types";
import type { StepView } from "../store/reducers";
import { StepList } from "./AgentSteps";
import { ChartCard } from "./ChartCard";

/** While the agent works: what it's doing right now, charts as they arrive, placeholders for the rest. */
export function Working({ fileName, steps, charts, hasProfile }: { fileName: string; steps: StepView[]; charts: ChartSpec[]; hasProfile: boolean }) {
  return (
    <div className="report" aria-busy="true">
      <section className="report__lede">
        <p className="label">Analysing</p>
        <h1 className="headline">{fileName}</h1>
        <p className="summary">
          {hasProfile
            ? "Statistics and data-quality checks are ready on the left. The assistant is now running calculations to write the report."
            : "Reading the workbook…"}
        </p>
      </section>

      <section className="card section">
        <h2 className="section__title">What the assistant is doing</h2>
        {steps.length === 0 ? <p className="muted small">Planning the analysis…</p> : <StepList steps={steps} live />}
      </section>

      <section className="kpis" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="card kpi skeleton-block" />
        ))}
      </section>

      <section className="charts">
        {charts.map((c) => (
          <ChartCard key={c.id} chart={c} />
        ))}
        {charts.length < 2 && <div className="card chart skeleton-block skeleton-block--tall" aria-hidden="true" />}
      </section>
    </div>
  );
}
