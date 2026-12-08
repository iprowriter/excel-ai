import { Download, MessageSquare, Trash2, Upload } from "lucide-react";
import type { SheetSummary } from "../types";
import { pluralize } from "../lib/format";
import { SAMPLE_NAME, SAMPLE_URL } from "../store/useApp";
import type { RecentUpload } from "../lib/recentStore";
import { RecentMenu } from "./RecentUploads";

interface Props {
  fileName: string | null;
  sheets: SheetSummary[];
  activeSheet: string | null;
  busy: boolean;
  /** The open file is the demo workbook: the actions invite the user to bring their own. */
  isDemo?: boolean;
  onSheet: (name: string) => void;
  onUpload: (file: File) => void;
  onClear: () => void;
  onToggleAssistant: () => void;
  recent?: RecentUpload[];
  uploadId?: string | null;
  onOpenRecent?: (id: string) => void;
  onRemoveRecent?: (id: string) => void;
  onClearRecent?: () => void;
}

export function TopBar({ fileName, sheets, activeSheet, busy, isDemo = false, onSheet, onUpload, onClear, onToggleAssistant, recent = [], uploadId = null, onOpenRecent = () => {}, onRemoveRecent = () => {}, onClearRecent = () => {} }: Props) {
  const active = sheets.find((s) => s.name === activeSheet);
  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand__mark" aria-hidden="true">
          SA
        </span>
        <span className="brand__name">Spreadsheet Analyst</span>
      </div>

      {fileName && (
        <div className="topbar__file">
          <span className="badge badge--file">XLSX</span>
          <span className="topbar__name">{fileName}</span>
          {active && (
            <span className="muted num">
              {pluralize(active.rows, "row")} · {pluralize(active.columns, "column")}
            </span>
          )}
          {sheets.length > 1 && (
            <nav className="sheet-tabs" aria-label="Sheets">
              {sheets.map((s) => (
                <button
                  key={s.name}
                  type="button"
                  className="sheet-tab"
                  aria-pressed={s.name === activeSheet}
                  disabled={busy || s.rows === 0}
                  title={s.rows === 0 ? "This sheet is empty" : undefined}
                  onClick={() => onSheet(s.name)}
                >
                  {s.name}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}

      {fileName && (
        <div className="topbar__actions">
          <button type="button" className="btn btn--ghost assistant-toggle" onClick={onToggleAssistant}>
            <MessageSquare size={16} aria-hidden="true" /> Ask
          </button>
          <RecentMenu recent={recent} current={uploadId} disabled={busy} onOpen={onOpenRecent} onRemove={onRemoveRecent} onClearAll={onClearRecent} />
          <a className="btn btn--ghost" href={SAMPLE_URL} download={SAMPLE_NAME} title="Download the demo workbook to open, edit and re-upload">
            <Download size={16} aria-hidden="true" /> Sample file
          </a>
          <button type="button" className="btn btn--ghost" onClick={() => onClear()} title="Delete this analysis from the server and start over">
            <Trash2 size={16} aria-hidden="true" /> Clear
          </button>
          <label className="btn btn--primary">
            <Upload size={16} aria-hidden="true" /> {isDemo ? "Upload your Excel" : "Upload another file"}
            <input
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="visually-hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onUpload(file);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      )}
    </header>
  );
}
