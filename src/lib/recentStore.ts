import type { ChatMessage, Report } from "../types";

/** One recent upload as listed in the UI. */
export interface RecentUpload {
  id: string;
  fileName: string;
  size: number;
  /** Last opened or updated (ms). */
  at: number;
  /** The server session it last had; it may have expired. */
  sessionId: string | null;
  sheet?: string;
  headline?: string;
}

/** What's needed to rebuild the analysis after the server session expires (ADR 0008). */
export interface SavedAnalysis {
  sheet?: string;
  report: Report | null;
  messages: ChatMessage[];
  suggestions: string[];
}

export interface StoredUpload extends RecentUpload {
  file: ArrayBuffer;
  saved: SavedAnalysis;
}

export interface RecentStore {
  list(): Promise<RecentUpload[]>;
  get(id: string): Promise<StoredUpload | undefined>;
  put(upload: StoredUpload): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

export const MAX_RECENT = 8;

const meta = (u: StoredUpload): RecentUpload => ({
  id: u.id,
  fileName: u.fileName,
  size: u.size,
  at: u.at,
  sessionId: u.sessionId,
  ...(u.sheet ? { sheet: u.sheet } : {}),
  ...(u.headline ? { headline: u.headline } : {}),
});
const newestFirst = (a: RecentUpload, b: RecentUpload) => b.at - a.at;

/** For environments without IndexedDB (tests, some private modes): lasts until the page closes. */
export function memoryStore(): RecentStore {
  const items = new Map<string, StoredUpload>();
  return {
    async list() {
      return [...items.values()].map(meta).sort(newestFirst);
    },
    async get(id) {
      return items.get(id);
    },
    async put(upload) {
      items.set(upload.id, upload);
      const extra = [...items.values()].sort(newestFirst).slice(MAX_RECENT);
      for (const u of extra) items.delete(u.id);
    },
    async remove(id) {
      items.delete(id);
    },
    async clear() {
      items.clear();
    },
  };
}

const DB = "spreadsheet-analyst";
const STORE = "uploads";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Recent uploads in IndexedDB: the file itself (≤ 5 MB) and its last report and chat. */
export function indexedDbStore(factory: IDBFactory = indexedDB): RecentStore {
  let db: Promise<IDBDatabase> | null = null;
  const open = () =>
    (db ??= new Promise((resolve, reject) => {
      const req = factory.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "id" });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }));
  const tx = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE);

  const all = async () => ((await request((await tx("readonly")).getAll())) as StoredUpload[]).sort(newestFirst);
  return {
    async list() {
      return (await all()).map(meta);
    },
    async get(id) {
      return (await request((await tx("readonly")).get(id))) as StoredUpload | undefined;
    },
    async put(upload) {
      await request((await tx("readwrite")).put(upload));
      for (const u of (await all()).slice(MAX_RECENT)) await request((await tx("readwrite")).delete(u.id));
    },
    async remove(id) {
      await request((await tx("readwrite")).delete(id));
    },
    async clear() {
      await request((await tx("readwrite")).clear());
    },
  };
}

export const recentStore: RecentStore = typeof indexedDB === "undefined" ? memoryStore() : indexedDbStore();
