const DB_NAME = 'capaclip_clip_vault_v1';
const DB_VERSION = 1;
const STORE_NAME = 'clips';

export interface VaultClipRecord {
  key: string;
  kind: 'rendered' | 'raw';
  sessionId?: string;
  blob?: Blob;
  aliasOf?: string;
  sizeBytes: number;
  updatedAt: number;
}

export interface VaultStatsSummary {
  renderedCount: number;
  renderedBytes: number;
  rawCount: number;
  rawBytes: number;
  totalBytes: number;
}

let dbPromise: Promise<IDBDatabase | null> | null = null;

function openVaultDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || !('indexedDB' in window)) {
    return Promise.resolve(null);
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = window.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        dbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        dbPromise = null;
        resolve(null);
      };
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });

  return dbPromise;
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

function reqPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

export function buildRenderedVaultKeys(opts: {
  sessionId?: string;
  renderedClipId?: string;
}): string[] {
  const keys: string[] = [];
  if (opts.renderedClipId) keys.push(`ren:${opts.renderedClipId}`);
  if (opts.sessionId) keys.push(`sess-ren:${opts.sessionId}`);
  return Array.from(new Set(keys));
}

export function buildRawVaultKeys(opts: {
  sessionId?: string;
  serverClipId?: string;
  mediaId?: string;
}): string[] {
  const keys: string[] = [];
  if (opts.serverClipId) keys.push(`raw:${opts.serverClipId}`);
  if (opts.sessionId) keys.push(`sess-raw:${opts.sessionId}`);
  if (opts.mediaId) keys.push(`media:${opts.mediaId}`);
  return Array.from(new Set(keys));
}

async function evictOldestRawEntries(db: IDBDatabase, maxToDelete = 3): Promise<number> {
  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const all = (await reqPromise(store.getAll())) as VaultClipRecord[];
    const rawPrimary = all
      .filter((r) => r.kind === 'raw' && r.blob && !r.aliasOf)
      .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0));

    let deleted = 0;
    const keysToRemove = new Set<string>();
    for (const entry of rawPrimary.slice(0, maxToDelete)) {
      keysToRemove.add(entry.key);
      for (const candidate of all) {
        if (candidate.aliasOf === entry.key) {
          keysToRemove.add(candidate.key);
        }
      }
      deleted += 1;
    }

    for (const k of keysToRemove) {
      store.delete(k);
    }
    await txDone(tx);
    return deleted;
  } catch {
    return 0;
  }
}

export async function saveVaultClip(
  keys: string[],
  blob: Blob,
  meta: { kind: 'rendered' | 'raw'; sessionId?: string }
): Promise<boolean> {
  const cleanKeys = Array.from(new Set(keys.filter(Boolean)));
  if (cleanKeys.length === 0 || !blob || blob.size === 0) return false;

  const db = await openVaultDb();
  if (!db) return false;

  const primaryKey = cleanKeys[cleanKeys.length - 1];
  const aliasKeys = cleanKeys.slice(0, -1);
  const now = Date.now();

  const writeAttempt = async () => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const primaryRecord: VaultClipRecord = {
      key: primaryKey,
      kind: meta.kind,
      sessionId: meta.sessionId,
      blob,
      sizeBytes: blob.size,
      updatedAt: now,
    };
    store.put(primaryRecord);
    for (const aliasKey of aliasKeys) {
      const aliasRecord: VaultClipRecord = {
        key: aliasKey,
        kind: meta.kind,
        sessionId: meta.sessionId,
        aliasOf: primaryKey,
        sizeBytes: blob.size,
        updatedAt: now,
      };
      store.put(aliasRecord);
    }
    await txDone(tx);
  };

  try {
    await writeAttempt();
    return true;
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    if (name === 'QuotaExceededError') {
      const evicted = await evictOldestRawEntries(db, 4);
      if (evicted > 0) {
        try {
          await writeAttempt();
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }
}

export async function getVaultClipBlob(keys: string[]): Promise<Blob | null> {
  const cleanKeys = Array.from(new Set(keys.filter(Boolean)));
  if (cleanKeys.length === 0) return null;

  const db = await openVaultDb();
  if (!db) return null;

  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    for (const key of cleanKeys) {
      const rec = (await reqPromise(store.get(key))) as VaultClipRecord | undefined;
      if (!rec) continue;
      if (rec.blob && rec.blob.size > 0) {
        return rec.blob;
      }
      if (rec.aliasOf) {
        const target = (await reqPromise(store.get(rec.aliasOf))) as VaultClipRecord | undefined;
        if (target?.blob && target.blob.size > 0) {
          return target.blob;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function deleteVaultClipsForSession(opts: {
  sessionId?: string;
  renderedClipId?: string;
  serverClipId?: string;
  mediaId?: string;
}): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;

  const directKeys = new Set([
    ...buildRenderedVaultKeys({
      sessionId: opts.sessionId,
      renderedClipId: opts.renderedClipId,
    }),
    ...buildRawVaultKeys({
      sessionId: opts.sessionId,
      serverClipId: opts.serverClipId,
      mediaId: opts.mediaId,
    }),
  ]);

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const all = (await reqPromise(store.getAll())) as VaultClipRecord[];
    for (const rec of all) {
      if (
        directKeys.has(rec.key) ||
        (rec.aliasOf && directKeys.has(rec.aliasOf)) ||
        (opts.sessionId && rec.sessionId === opts.sessionId)
      ) {
        store.delete(rec.key);
      }
    }
    await txDone(tx);
  } catch {
    // ignore
  }
}

export async function clearVaultClips(): Promise<void> {
  const db = await openVaultDb();
  if (!db) return;

  try {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    await txDone(tx);
  } catch {
    // ignore
  }
}

export async function getVaultStats(): Promise<VaultStatsSummary> {
  const empty: VaultStatsSummary = {
    renderedCount: 0,
    renderedBytes: 0,
    rawCount: 0,
    rawBytes: 0,
    totalBytes: 0,
  };
  const db = await openVaultDb();
  if (!db) return empty;

  try {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const all = (await reqPromise(tx.objectStore(STORE_NAME).getAll())) as VaultClipRecord[];
    let renderedCount = 0;
    let renderedBytes = 0;
    let rawCount = 0;
    let rawBytes = 0;
    for (const rec of all) {
      if (!rec.blob || rec.aliasOf) continue;
      const sz = rec.blob.size || rec.sizeBytes || 0;
      if (rec.kind === 'rendered') {
        renderedCount += 1;
        renderedBytes += sz;
      } else {
        rawCount += 1;
        rawBytes += sz;
      }
    }
    return {
      renderedCount,
      renderedBytes,
      rawCount,
      rawBytes,
      totalBytes: renderedBytes + rawBytes,
    };
  } catch {
    return empty;
  }
}
