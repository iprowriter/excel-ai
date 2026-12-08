import { useEffect, useRef, useState, type FormEvent } from "react";
import Markdown from "react-markdown";
import { ArrowRight, X } from "lucide-react";
import type { StepView, UiMessage } from "../store/reducers";
import { AgentSteps, StepList } from "./AgentSteps";
import { ChartCard } from "./ChartCard";

const MAX_LENGTH = 2000;

function AssistantMessage({ message }: { message: UiMessage }) {
  const thinking = message.status === "streaming" && !message.content;
  return (
    <div className="msg msg--assistant">
      {message.steps.length > 0 && message.status === "streaming" && <StepList steps={message.steps} live />}
      {thinking && message.steps.length === 0 && (
        <div className="bubble bubble--assistant typing" aria-label="Thinking">
          <span />
          <span />
          <span />
        </div>
      )}
      {message.content && (
        <div className={`bubble bubble--assistant markdown${message.status === "error" ? " bubble--error" : ""}`}>
          <Markdown>{message.content}</Markdown>
        </div>
      )}
      {message.charts.map((c) => (
        <ChartCard key={c.id} chart={c} />
      ))}
      {message.recorded && message.status === "done" && (
        <span className="source" title="This starter question was answered by a real run recorded in the repo. Questions you type go to the model live.">
          Recorded answer
        </span>
      )}
      {message.sources.length > 0 && message.status !== "streaming" && (
        <span className="source">from: {message.sources.map((s) => s.label).join(" · ")}</span>
      )}
    </div>
  );
}

interface Props {
  enabled: boolean;
  analysisSteps: StepView[];
  messages: UiMessage[];
  suggestions: string[];
  busy: boolean;
  open: boolean;
  onAsk: (q: string) => void;
  onClose: () => void;
}

export function Assistant({ enabled, analysisSteps, messages, suggestions, busy, open, onAsk, onClose }: Props) {
  const [input, setInput] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const last = messages.at(-1);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, last?.content.length, last?.steps.length]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = input.trim();
    if (!q || busy || !enabled) return;
    onAsk(q);
    setInput("");
  };

  return (
    <aside className={`card assistant${open ? " assistant--open" : ""}`} aria-label="Assistant">
      <div className="assistant__head">
        <div>
          <h2 className="section__title">Assistant</h2>
          <span className="source">Answers by running calculations on your sheet</span>
        </div>
        <button type="button" className="icon-button assistant__close" aria-label="Close assistant" onClick={onClose}>
          <X size={18} />
        </button>
      </div>

      <AgentSteps steps={analysisSteps} title="Analysis" />

      <div className="assistant__messages">
        {messages.length === 0 && (
          <p className="muted small assistant__hint">
            {enabled ? "Ask anything about this sheet, for example which product has the best margin." : "The assistant is ready once the analysis finishes."}
          </p>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="msg msg--user">
              <div className="bubble bubble--user">{m.content}</div>
            </div>
          ) : (
            <AssistantMessage key={m.id} message={m} />
          )
        )}
        <div ref={endRef} />
      </div>

      <div className="assistant__foot">
        {suggestions.length > 0 && (
          <div className="chips" aria-label="Suggested questions">
            {messages.length === 0 && <span className="label chips__label">Try asking</span>}
            {suggestions.map((s) => (
              <button key={s} type="button" className="chip" disabled={busy || !enabled} onClick={() => onAsk(s)}>
                {s}
              </button>
            ))}
          </div>
        )}
        <form className="ask" onSubmit={submit}>
          <label htmlFor="ask-input" className="visually-hidden">
            Ask about your data
          </label>
          <input
            id="ask-input"
            type="text"
            placeholder={enabled ? "Ask about your data…" : "Waiting for the analysis…"}
            value={input}
            maxLength={MAX_LENGTH}
            disabled={!enabled}
            onChange={(e) => setInput(e.target.value)}
          />
          <button type="submit" className="send" aria-label="Send" disabled={!enabled || busy || !input.trim()}>
            <ArrowRight size={18} />
          </button>
        </form>
        <p className="fineprint">Column statistics and questions are sent to Google Gemini. Files aren't stored.</p>
      </div>
    </aside>
  );
}
