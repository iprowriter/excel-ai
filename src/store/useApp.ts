import { create } from "zustand";
import { api, ApiError } from "../api/client";
import type { SessionSnapshot, StreamEvent } from "../types";
import {
  applyAnalysisEvent,
  applyChatEvent,
  beginAnalysis,
  beginChat,
  failAnalysis,
  failChat,
  fromSnapshot,
  initialAnalysis,
  toChatMessages,
  toUiMessages,
  type AnalysisState,
} from "./reducers";
import { recentStore, type RecentUpload, type SavedAnalysis, type StoredUpload } from "../lib/recentStore";

interface Actions {
  /** First load: restore this tab's analysis, or open the demo workbook unless the user cleared it. */
  start: () => Promise<void>;
  /** `notice` is shown in the banner while the new analysis runs (e.g. why the demo opened). */
  analyze: (file: File, notice?: string) => Promise<void>;
  analyzeSample: (notice?: string) => Promise<void>;
  switchSheet: (sheet: string) => Promise<void>;
  /** Runs the active sheet's analysis again, keeping the chat: used when a session has no report. */
  reanalyze: () => Promise<void>;
  /** Re-runs the active sheet with the model, ignoring the recording and the cache. */
  runLive: () => Promise<void>;
  ask: (question: string) => Promise<void>;
  /** Reopens this tab's server session after a reload; rebuilds it from Recent if it expired. */
  restore: (sessionId: string) => Promise<void>;
  /** Reopens a recent upload: its live session, or the saved file and analysis if that expired (ADR 0008). */
  openRecent: (id: string) => Promise<void>;
  removeRecent: (id: string) => Promise<void>;
  clearRecent: () => Promise<void>;
  /** Back to the upload screen; the session stays on the server. */
  reset: () => void;
  /** Deletes the session's data on the server and shows the upload screen, also after a refresh. */
  forget: () => Promise<void>;
  dismissError: () => void;
}

export type AppState = AnalysisState & {
  /** The user's recent uploads, newest first (never the demo). */
  recent: RecentUpload[];
  /** Which recent upload is open, if any. */
  uploadId: string | null;
} & Actions;

const CURRENT_KEY = "currentSession";
const CLEARED_KEY = "demoCleared";
/** Recent files used to be session ids in localStorage, useless once the session expired. */
const LEGACY_RECENT_KEYS = ["recentFiles", "recentFiles.v2"];
/** The demo workbook (fictional data), served from public/ and opened on first visit. */
export const SAMPLE_NAME = "sample-sales-2025-2026.xlsx";
export const SAMPLE_URL = `/${SAMPLE_NAME}`;

export const isSample = (fileName: string | null) => fileName === SAMPLE_NAME;

async function bytesOf(file: File): Promise<ArrayBuffer> {
  return typeof file.arrayBuffer === "function" ? file.arrayBuffer() : new Response(file).arrayBuffer();
}

/** Same file, same entry: a content hash where the browser has one, else name and size. */
async function uploadIdOf(name: string, bytes: ArrayBuffer): Promise<string> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return `${name}:${bytes.byteLength}`;
  }
}

/** Saving to IndexedDB can fail (quota, private mode); Recent is a convenience, so that never breaks the app. */
async function quietly<T>(work: () => Promise<T>): Promise<T | undefined> {
  try {
    return await work();
  } catch {
    return undefined;
  }
}

function rememberCurrent(sessionId: string | null) {
  if (sessionId) sessionStorage.setItem(CURRENT_KEY, sessionId);
  else sessionStorage.removeItem(CURRENT_KEY);
}

export function currentSessionId(): string | null {
  return sessionStorage.getItem(CURRENT_KEY);
}

const EXPIRED = "That analysis has expired. Upload the file again to continue.";

const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";
const message = (err: unknown) => (err instanceof Error ? err.message : "Something went wrong.");

/** One stream at a time: starting another (or resetting) cancels the previous one and any chat. */
let controller: AbortController | null = null;
let chatController: AbortController | null = null;
function cancelAll() {
  controller?.abort();
  chatController?.abort();
}
function newController(): AbortController {
  cancelAll();
  controller = new AbortController();
  return controller;
}

export const useApp = create<AppState>((set, get) => {
  const refreshRecent = async () => {
    const recent = await quietly(() => recentStore.list());
    if (recent) set({ recent });
  };

  /** Saves the open upload's session id, report and finished chat, so it can be reopened after the session expires. */
  const persist = async () => {
    const { uploadId, sessionId, activeSheet, report, messages, suggestions } = get();
    if (!uploadId) return;
    await quietly(async () => {
      const stored = await recentStore.get(uploadId);
      if (!stored) return;
      const saved: SavedAnalysis = { sheet: activeSheet ?? undefined, report, messages: toChatMessages(messages).slice(-40), suggestions };
      await recentStore.put({ ...stored, at: Date.now(), sessionId, sheet: saved.sheet, headline: report?.headline, saved });
    });
    await refreshRecent();
  };

  const runAnalysis = async (start: (onEvent: (e: StreamEvent) => void, signal: AbortSignal) => Promise<void>, onSession?: (sessionId: string) => Promise<void>) => {
    const { signal } = newController();
    try {
      await start((e) => {
        if (signal.aborted) return;
        set((s) => applyAnalysisEvent(s, e));
        if (e.event === "session") {
          rememberCurrent(e.data.sessionId);
          void onSession?.(e.data.sessionId);
        }
      }, signal);
      // A stream that ends without "done" (connection dropped) still has to leave "analyzing".
      if (!signal.aborted && get().status === "analyzing") set((s) => failAnalysis(s, "The connection closed before the analysis finished."));
    } catch (err) {
      if (isAbort(err) || signal.aborted) return;
      set((s) => failAnalysis(s, message(err)));
    }
    if (!signal.aborted) await persist();
  };

  /** Uploads a file, listing it in Recent unless it's the demo. `saved` rebuilds an expired session without the model. */
  const upload = async (file: File, saved?: SavedAnalysis) => {
    if (isSample(file.name)) {
      // The demo opens on every visit; listing it would bury the user's own files.
      set({ uploadId: null });
      await runAnalysis((onEvent, signal) => api.analyze(file, onEvent, signal));
      return;
    }
    const bytes = await bytesOf(file);
    const id = await uploadIdOf(file.name, bytes);
    set({ uploadId: id });
    const onSession = async (sessionId: string) => {
      await quietly(async () => {
        const previous = await recentStore.get(id);
        const entry: StoredUpload = {
          id,
          fileName: file.name,
          size: bytes.byteLength,
          at: Date.now(),
          sessionId,
          sheet: previous?.sheet,
          headline: previous?.headline,
          file: bytes,
          saved: previous?.saved ?? { report: null, messages: [], suggestions: [] },
        };
        await recentStore.put(entry);
      });
      await refreshRecent();
    };
    const restore = saved?.report ? JSON.stringify(saved) : undefined;
    await runAnalysis((onEvent, signal) => api.analyze(file, onEvent, signal, restore), onSession);
    // The server rebuilt the chat too, but the stream only carries the report.
    if (restore && saved && get().uploadId === id && get().status === "ready") {
      set({ messages: toUiMessages(saved.messages) });
      await persist();
    }
  };

  /** Runs the active sheet again, keeping the profile and the chat. */
  const rerun = async (live: boolean) => {
    const { sessionId, fileName, activeSheet, status } = get();
    if (!sessionId || !fileName || !activeSheet || status === "analyzing") return;
    set((s) => ({ ...beginAnalysis(s, fileName, true), profile: s.profile, messages: s.messages, error: null }));
    await runAnalysis((onEvent, signal) => api.switchSheet(sessionId, activeSheet, onEvent, signal, live));
  };

  return {
    ...initialAnalysis,
    recent: [],
    uploadId: null,

    start: async () => {
      for (const key of LEGACY_RECENT_KEYS) localStorage.removeItem(key);
      await refreshRecent();
      const id = currentSessionId();
      if (id) {
        await get().restore(id);
        if (get().status !== "idle") return;
      }
      if (sessionStorage.getItem(CLEARED_KEY)) return;
      // An expired analysis falls back to the demo, saying why. Any other failure (server down) stays visible.
      const error = get().error;
      if (error && error !== EXPIRED) return;
      await get().analyzeSample(error ? "That analysis has expired. Showing the demo workbook instead." : undefined);
    },

    analyze: async (file, notice) => {
      if (!file.name.toLowerCase().endsWith(".xlsx")) {
        set({ error: "Only .xlsx files are supported." });
        return;
      }
      sessionStorage.removeItem(CLEARED_KEY);
      set((s) => ({ ...beginAnalysis(s, file.name), error: typeof notice === "string" ? notice : null }));
      await upload(file);
    },

    analyzeSample: async (notice) => {
      let file: File;
      try {
        const res = await fetch(SAMPLE_URL);
        if (!res.ok) throw new Error();
        file = new File([await res.blob()], SAMPLE_NAME);
      } catch {
        set({ error: "Couldn't load the demo workbook." });
        return;
      }
      await get().analyze(file, notice);
    },

    switchSheet: async (sheet) => {
      const { sessionId, fileName, activeSheet, status } = get();
      if (!sessionId || !fileName || sheet === activeSheet || status === "analyzing") return;
      set((s) => ({ ...beginAnalysis(s, fileName, true), activeSheet: sheet }));
      await runAnalysis((onEvent, signal) => api.switchSheet(sessionId, sheet, onEvent, signal));
    },

    reanalyze: () => rerun(false),
    runLive: () => rerun(true),

    ask: async (question) => {
      const text = question.trim();
      const { sessionId, chatBusy } = get();
      if (!sessionId || !text || chatBusy) return;
      set((s) => beginChat(s, text));
      chatController = new AbortController();
      const { signal } = chatController;
      try {
        await api.ask(sessionId, text, (e) => !signal.aborted && set((s) => applyChatEvent(s, e)), signal);
        if (!signal.aborted && get().chatBusy) set((s) => failChat(s, "The connection closed early."));
      } catch (err) {
        if (isAbort(err) || signal.aborted) return;
        const { uploadId } = get();
        if (err instanceof ApiError && err.status === 404 && uploadId) {
          // The session expired while the page was open: rebuild it from Recent and ask again.
          set((s) => ({ messages: s.messages.slice(0, -2), chatBusy: false }));
          await get().openRecent(uploadId);
          if (get().sessionId && get().sessionId !== sessionId && get().status === "ready") return get().ask(text);
        }
        set((s) => failChat(s, message(err)));
        return;
      }
      if (!signal.aborted) await persist();
    },

    restore: async (sessionId) => {
      newController();
      let snapshot: SessionSnapshot;
      try {
        snapshot = await api.getSession(sessionId);
      } catch (err) {
        rememberCurrent(null);
        if (err instanceof ApiError && err.status === 404) {
          const saved = get().recent.find((r) => r.sessionId === sessionId);
          if (saved) return get().openRecent(saved.id);
          set({ ...initialAnalysis, uploadId: null, error: EXPIRED });
        } else {
          set({ ...initialAnalysis, uploadId: null, error: message(err) });
        }
        return;
      }
      set({ ...fromSnapshot(snapshot), uploadId: get().recent.find((r) => r.sessionId === sessionId)?.id ?? null });
      rememberCurrent(sessionId);
      // No report means the analysis was cut off (the page reloaded while it ran): run it again.
      if (!snapshot.report) await get().reanalyze();
      else await persist();
    },

    openRecent: async (id) => {
      if (get().status === "analyzing" && get().uploadId === id) return;
      const stored = await quietly(() => recentStore.get(id));
      if (!stored) {
        await refreshRecent();
        set({ error: "That file is no longer in Recent. Upload it again to continue." });
        return;
      }
      sessionStorage.removeItem(CLEARED_KEY);
      if (stored.sessionId) {
        newController();
        try {
          const snapshot = await api.getSession(stored.sessionId);
          set({ ...fromSnapshot(snapshot), uploadId: id, error: null });
          rememberCurrent(stored.sessionId);
          if (!snapshot.report) await get().reanalyze();
          else await persist();
          return;
        } catch (err) {
          if (!(err instanceof ApiError && err.status === 404)) {
            set({ error: message(err) });
            return;
          }
        }
      }
      // The session expired: send the saved file back, with the report and chat so the model isn't needed.
      const file = new File([stored.file], stored.fileName);
      set((s) => ({ ...beginAnalysis(s, stored.fileName), error: null }));
      await upload(file, stored.saved);
    },

    removeRecent: async (id) => {
      await quietly(() => recentStore.remove(id));
      if (get().uploadId === id) set({ uploadId: null });
      await refreshRecent();
    },

    clearRecent: async () => {
      await quietly(() => recentStore.clear());
      set({ uploadId: null });
      await refreshRecent();
    },

    reset: () => {
      cancelAll();
      rememberCurrent(null);
      set({ ...initialAnalysis, uploadId: null });
    },

    forget: async () => {
      const { sessionId, uploadId } = get();
      get().reset();
      sessionStorage.setItem(CLEARED_KEY, "1");
      if (!sessionId) return;
      // The file stays in Recent (it's in this browser only); reopening it starts a new session.
      if (uploadId) {
        await quietly(async () => {
          const stored = await recentStore.get(uploadId);
          if (stored) await recentStore.put({ ...stored, sessionId: null });
        });
        await refreshRecent();
      }
      try {
        await api.deleteSession(sessionId);
      } catch (err) {
        if (!(err instanceof ApiError && err.status === 404)) set({ error: `Couldn't delete the data: ${message(err)}` });
      }
    },

    dismissError: () => set({ error: null }),
  };
});
