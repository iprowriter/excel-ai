import { useRef, useState, type DragEvent } from "react";
import { Download, FileSpreadsheet } from "lucide-react";
import { SAMPLE_NAME, SAMPLE_URL } from "../store/useApp";
import type { RecentUpload } from "../lib/recentStore";
import { RecentSection } from "./RecentUploads";

interface Props {
  onFile: (file: File) => void;
  onSample: () => void;
  recent?: RecentUpload[];
  onOpenRecent?: (id: string) => void;
  onRemoveRecent?: (id: string) => void;
}

/** Drop zone: dropping or choosing a file starts the analysis straight away. */
export function EmptyState({ onFile, onSample, recent = [], onOpenRecent = () => {}, onRemoveRecent = () => {} }: Props) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) onFile(file);
  };

  return (
    <section className="empty">
      <div
        className={`dropzone${dragging ? " dropzone--active" : ""}`}
        data-testid="dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <FileSpreadsheet size={40} aria-hidden="true" className="dropzone__icon" />
        <h1 className="dropzone__title">Drop an Excel file to analyse it</h1>
        <p className="dropzone__text">
          You'll get exact statistics, data-quality checks and an AI-written report, then you can ask questions about the data.
        </p>
        <div className="dropzone__actions">
          <label className="btn btn--primary">
            Choose an .xlsx file
            <input
              ref={inputRef}
              type="file"
              accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="visually-hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onFile(file);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className="btn btn--ghost" onClick={() => onSample()}>
            Open the demo workbook
          </button>
        </div>
        <a className="dropzone__download" href={SAMPLE_URL} download={SAMPLE_NAME}>
          <Download size={14} aria-hidden="true" /> Download the sample to see its format
        </a>
        <p className="fineprint">Up to 5 MB. Column statistics and your questions are sent to Google Gemini. The server doesn't keep your file.</p>
      </div>
      <RecentSection recent={recent} current={null} onOpen={onOpenRecent} onRemove={onRemoveRecent} />
    </section>
  );
}
