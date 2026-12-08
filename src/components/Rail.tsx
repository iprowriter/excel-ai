import { useState } from "react";
import { AlertTriangle, ChevronDown, Info } from "lucide-react";
import type { ColumnKind, ColumnProfile, Issue, SheetProfile } from "../types";
import { pluralize } from "../lib/format";

const KIND_LABEL: Record<ColumnKind, string> = { numeric: "num", date: "date", categorical: "cat", text: "text" };
const KIND_TITLE: Record<ColumnKind, string> = {
  numeric: "Numeric",
  date: "Date",
  categorical: "Category",
  text: "Free text",
};

function columnNote(c: ColumnProfile, rows: number): string | null {
  if (c.missing > 0) return `${Math.round((c.missing / Math.max(rows, 1)) * 100)}% empty`;
  if (c.kind === "numeric" && c.coercedFromText) return "text → number";
  if (c.kind === "categorical") return pluralize(c.uniqueCount, "value");
  return null;
}

export function ColumnList({ profile }: { profile: SheetProfile }) {
  return (
    <section className="card rail__section" aria-labelledby="columns-h">
      <h2 id="columns-h" className="label">
        Columns
      </h2>
      <ul className="columns">
        {profile.columns.map((name) => {
          const c = profile.summary[name];
          const derived = profile.derived.find((d) => d.column === name);
          const note = columnNote(c, profile.rows);
          return (
            <li key={name} className="columns__item">
              <span className={`badge badge--${c.kind}`} title={KIND_TITLE[c.kind]}>
                {KIND_LABEL[c.kind]}
              </span>
              <span className="columns__name" title={derived ? `= ${derived.formula}` : undefined}>
                {name}
                {derived && <span className="columns__formula"> = {derived.formula}</span>}
              </span>
              {note && <span className="columns__note">{note}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function QualityList({ issues }: { issues: Issue[] }) {
  return (
    <section className="card rail__section" aria-labelledby="quality-h">
      <h2 id="quality-h" className="label">
        Data quality · {issues.length}
      </h2>
      {issues.length === 0 ? (
        <p className="muted small">No problems found.</p>
      ) : (
        <ul className="issues">
          {issues.map((q, i) => (
            <li key={i} className="issue">
              <span className={`tag tag--${q.severity}`}>
                {q.severity === "watch" ? <AlertTriangle size={12} aria-hidden="true" /> : <Info size={12} aria-hidden="true" />}
                {q.severity === "watch" ? "Watch" : "Info"}
              </span>
              <p className="issue__text">{q.message}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

interface RailProps {
  profile: SheetProfile | null;
}

/** Columns and quality. Collapses behind a "Data" button on phones. */
export function Rail({ profile }: RailProps) {
  const [open, setOpen] = useState(false);
  return (
    <aside className={`rail${open ? " rail--open" : ""}`} aria-label="Data">
      <button type="button" className="rail__toggle btn btn--ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Data: columns and quality <ChevronDown size={16} aria-hidden="true" />
      </button>
      <div className="rail__body">
        {profile ? (
          <>
            <ColumnList profile={profile} />
            <QualityList issues={profile.quality} />
          </>
        ) : (
          <div className="card rail__section skeleton-block" aria-hidden="true" />
        )}
      </div>
    </aside>
  );
}
