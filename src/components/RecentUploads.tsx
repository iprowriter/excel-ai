import { useEffect, useRef, useState } from "react";
import { ChevronDown, FileSpreadsheet, History, X } from "lucide-react";
import type { RecentUpload } from "../lib/recentStore";

interface ListProps {
  recent: RecentUpload[];
  current: string | null;
  disabled?: boolean;
  onOpen: (id: string) => void;
  onRemove: (id: string) => void;
}

function ago(at: number, now = Date.now()): string {
  const minutes = Math.round((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days} d ago`;
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function size(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** The user's recent uploads; each reopens with its report and chat. */
export function RecentList({ recent, current, disabled, onOpen, onRemove }: ListProps) {
  return (
    <ul className="recent">
      {recent.map((r) => (
        <li key={r.id} className="recent__item">
          <button
            type="button"
            className="recent__open"
            aria-current={r.id === current ? "true" : undefined}
            disabled={disabled}
            onClick={() => onOpen(r.id)}
          >
            <FileSpreadsheet size={18} aria-hidden="true" className="recent__icon" />
            <span className="recent__text">
              <span className="recent__name">{r.fileName}</span>
              {r.headline && <span className="recent__headline">{r.headline}</span>}
              <span className="recent__meta">
                {[r.sheet, size(r.size), ago(r.at)].filter(Boolean).join(" · ")}
              </span>
            </span>
          </button>
          <button type="button" className="icon-button recent__remove" aria-label={`Remove ${r.fileName} from recent files`} onClick={() => onRemove(r.id)}>
            <X size={14} />
          </button>
        </li>
      ))}
    </ul>
  );
}

const PRIVACY = "Kept in this browser only, so you can reopen a file with its report and chat.";

/** "Recent" in the top bar: a menu of recent uploads. Hidden until there is one. */
export function RecentMenu(props: ListProps & { onClearAll: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (props.recent.length === 0) return null;
  return (
    <div className="recent-menu" ref={ref}>
      <button type="button" className="btn btn--ghost" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)}>
        <History size={16} aria-hidden="true" /> Recent <span className="recent-menu__count">{props.recent.length}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div className="recent-menu__panel card" role="region" aria-label="Recent files">
          <div className="recent-menu__head">
            <span className="label">Recent files</span>
            <button type="button" className="link-button fineprint" onClick={props.onClearAll}>
              Clear history
            </button>
          </div>
          <RecentList
            {...props}
            onOpen={(id) => {
              setOpen(false);
              props.onOpen(id);
            }}
          />
          <p className="fineprint">{PRIVACY}</p>
        </div>
      )}
    </div>
  );
}

/** Recent uploads on the upload screen. */
export function RecentSection(props: ListProps) {
  if (props.recent.length === 0) return null;
  return (
    <section className="card recent-section" aria-labelledby="recent-h">
      <h2 id="recent-h" className="label">
        Your recent files
      </h2>
      <RecentList {...props} />
      <p className="fineprint">{PRIVACY}</p>
    </section>
  );
}
