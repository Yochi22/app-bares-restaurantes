export interface QueuedCommand {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  at: number;
}

const DB_NAME = "barralan-offline";
const STORE = "commands";
const LS_KEY = "barralan-offline-queue";

let lastAt = 0;
let dbPromise: Promise<IDBDatabase | null> | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === "undefined") return resolve(null);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: "id" });
      store.createIndex("at", "at");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

function tx<T>(db: IDBDatabase, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(req.result);
    t.onerror = () => reject(t.error);
  });
}

function lsRead(): QueuedCommand[] {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) ?? "[]") as QueuedCommand[];
  } catch {
    return [];
  }
}

function lsWrite(list: QueuedCommand[]): void {
  try {
    localStorage.setItem(LS_KEY, JSON.stringify(list));
  } catch {
    /* sin espacio */
  }
}

export const offlineQueue = {
  async add(input: QueuedCommand): Promise<void> {
    lastAt = Math.max(input.at, lastAt + 1);
    const cmd = { ...input, at: lastAt };
    const db = await openDb();
    if (!db) return lsWrite([...lsRead(), cmd]);
    await tx(db, "readwrite", (s) => s.put(cmd));
  },

  async peek(): Promise<QueuedCommand | null> {
    const db = await openDb();
    if (!db) return lsRead()[0] ?? null;
    const first = await tx(db, "readonly", (s) => s.index("at").openCursor());
    return (first?.value as QueuedCommand | undefined) ?? null;
  },

  async remove(id: string): Promise<void> {
    const db = await openDb();
    if (!db) return lsWrite(lsRead().filter((c) => c.id !== id));
    await tx(db, "readwrite", (s) => s.delete(id));
  },

  async count(): Promise<number> {
    const db = await openDb();
    if (!db) return lsRead().length;
    return tx(db, "readonly", (s) => s.count());
  },
};
