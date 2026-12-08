import { AlertCircle, Check, Loader2 } from "lucide-react";
import type { StepView } from "../store/reducers";

function StepIcon({ state }: { state: StepView["state"] }) {
  if (state === "running") return <Loader2 size={14} className="spin" aria-label="Running" />;
  if (state === "error") return <AlertCircle size={14} className="step__icon--error" aria-label="Failed" />;
  return <Check size={14} className="step__icon--done" aria-label="Done" />;
}

/** The tool calls behind an answer, as they happen. */
export function StepList({ steps, live = false }: { steps: StepView[]; live?: boolean }) {
  return (
    <ol className="steps" aria-live={live ? "polite" : undefined}>
      {steps.map((s) => (
        <li key={s.id} className={`step step--${s.state}`}>
          <StepIcon state={s.state} />
          <span className="step__label">{s.label}</span>
          {s.summary && s.state !== "running" && <span className="step__summary">{s.summary}</span>}
        </li>
      ))}
    </ol>
  );
}

export function AgentSteps({ steps, title, open = false, live = false }: { steps: StepView[]; title: string; open?: boolean; live?: boolean }) {
  if (steps.length === 0) return null;
  return (
    <details className="agent-steps" open={open}>
      <summary>
        {title} · {steps.length} step{steps.length === 1 ? "" : "s"}
      </summary>
      <StepList steps={steps} live={live} />
    </details>
  );
}
