import { useEffect, useRef, useState } from "react";
import { Download, RotateCw, X } from "lucide-react";
import { isSample, SAMPLE_NAME, SAMPLE_URL, useApp } from "./store/useApp";
import { TopBar } from "./components/TopBar";
import { EmptyState } from "./components/EmptyState";
import { Rail } from "./components/Rail";
import { ReportView } from "./components/Report";
import { Working } from "./components/Working";
import { Assistant } from "./components/Assistant";
import type { SheetProfile } from "./types";

function periodOf(profile: SheetProfile | null): string | undefined {
  if (!profile) return undefined;
  const date = Object.values(profile.summary).find((c) => c.kind === "date");
  if (!date || date.kind !== "date") return undefined;
  const fmt = (iso: string) => new Date(iso.length === 7 ? `${iso}-01` : iso).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return date.min === date.max ? fmt(date.min) : `${fmt(date.min)} – ${fmt(date.max)}`;
}

export default function App() {
  const s = useApp();
  const [assistantOpen, setAssistantOpen] = useState(false);

  // StrictMode runs effects twice in development; one demo analysis is enough.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void useApp.getState().start();
  }, []);

  const hasFile = s.status !== "idle" || s.profile !== null;
  const demo = hasFile && isSample(s.fileName);

  return (
    <div className="app">
      <TopBar
        fileName={hasFile ? s.fileName : null}
        sheets={s.sheets}
        activeSheet={s.activeSheet}
        busy={s.status === "analyzing" || s.chatBusy}
        onSheet={s.switchSheet}
        onUpload={s.analyze}
        onClear={s.forget}
        isDemo={demo}
        recent={s.recent}
        uploadId={s.uploadId}
        onOpenRecent={(id) => void s.openRecent(id)}
        onRemoveRecent={(id) => void s.removeRecent(id)}
        onClearRecent={() => void s.clearRecent()}
        onToggleAssistant={() => setAssistantOpen((o) => !o)}
      />

      {s.error && (
        <div className="banner" role="alert">
          <span>{s.error}</span>
          <button type="button" className="icon-button" aria-label="Dismiss" onClick={s.dismissError}>
            <X size={16} />
          </button>
        </div>
      )}

      {demo && (
        <p className="demo-note">
          <span className="demo-note__tag">Demo</span>
          <span>
            You're looking at a fictional sales workbook. <strong>Upload your own .xlsx</strong> to analyse it, or download this one,
            change anything you like, and upload it again.
          </span>
          <a className="demo-note__link" href={SAMPLE_URL} download={SAMPLE_NAME}>
            <Download size={14} aria-hidden="true" /> Download the sample
          </a>
        </p>
      )}

      {!hasFile ? (
        <EmptyState
          onFile={(file) => void s.analyze(file)}
          onSample={() => void s.analyzeSample()}
          recent={s.recent}
          onOpenRecent={(id) => void s.openRecent(id)}
          onRemoveRecent={(id) => void s.removeRecent(id)}
        />
      ) : (
        <div className="layout">
          <Rail profile={s.profile} />
          <main className="main">
            {s.status === "analyzing" ? (
              <Working fileName={s.fileName ?? ""} steps={s.steps} charts={s.liveCharts} hasProfile={!!s.profile} />
            ) : s.report ? (
              <ReportView report={s.report} period={periodOf(s.profile)} onRunLive={s.chatBusy ? undefined : () => void s.runLive()} />
            ) : (
              <section className="card section no-report">
                <h1 className="section__title">The report didn't finish</h1>
                <p className="muted">The statistics and data-quality checks on the left are complete, and you can still ask questions.</p>
                <div>
                  <button type="button" className="btn btn--primary" onClick={() => void s.reanalyze()}>
                    <RotateCw size={16} aria-hidden="true" /> Write the report again
                  </button>
                </div>
              </section>
            )}
          </main>
          <Assistant
            enabled={s.status === "ready" && !!s.sessionId}
            analysisSteps={s.steps}
            messages={s.messages}
            suggestions={s.suggestions}
            busy={s.chatBusy}
            open={assistantOpen}
            onAsk={s.ask}
            onClose={() => setAssistantOpen(false)}
          />
        </div>
      )}
    </div>
  );
}
