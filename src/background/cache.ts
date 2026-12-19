import { sha256Hex } from '../shared/hash';
import type { ProviderId, WordMark } from '../shared/types';

export interface CachedAudioChunk {
  key: string;
  audioBytes: ArrayBuffer;
  mimeType: string;
  speechMarks: WordMark[];
  billableChars: number;
  byteLength: number;
  lastAccessedAt: number;
}

export interface AudioChunkCache {
  get(key: string): Promise<CachedAudioChunk | null>;
  set(entry: Omit<CachedAudioChunk, 'byteLength' | 'lastAccessedAt'>): Promise<void>;
  stats(): Promise<{ entries: number; totalBytes: number }>;
  clear(): Promise<void>;
}

// Keep the original database name so existing audio stays available after the rename.
const DB_NAME = 'speechify_ai_reader_cache';
const DB_VERSION = 1;
const STORE_NAME = 'audio_chunks';
const DEFAULT_MAX_BYTES = 150 * 1024 * 1024; // 150 MiB
const DEFAULT_MAX_ENTRIES = 500;

export async function buildChunkCacheKey(params: {
  provider: ProviderId;
  model: string;
  voiceId: string;
  language?: string;
  textNormalization?: boolean;
  loudnessNormalization?: boolean;
  text: string;
}): Promise<string> {
  const canonical = JSON.stringify([
    params.provider,
    params.model,
    params.voiceId,
    params.language ?? '',
    params.textNormalization ? 1 : 0,
    params.loudnessNormalization ? 1 : 0,
    params.text,
  ]);
  return sha256Hex(canonical);
}

/**
 * In-memory LRU cache (used in unit tests or fallback when IndexedDB is unavailable).
 */
export class MemoryAudioCache implements AudioChunkCache {
  private readonly map = new Map<string, CachedAudioChunk>();
  private readonly maxBytes: number;
  private readonly maxEntries: number;
  private totalBytes = 0;

  constructor(maxBytes = DEFAULT_MAX_BYTES, maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
  }

  async get(key: string): Promise<CachedAudioChunk | null> {
    const entry = this.map.get(key);
    if (!entry) return null;
    // Refresh LRU position
    this.map.delete(key);
    entry.lastAccessedAt = Date.now();
    this.map.set(key, entry);
    return entry;
  }

  async set(raw: Omit<CachedAudioChunk, 'byteLength' | 'lastAccessedAt'>): Promise<void> {
    const existing = this.map.get(raw.key);
    if (existing) {
      this.totalBytes -= existing.byteLength;
      this.map.delete(raw.key);
    }
    const byteLength = raw.audioBytes.byteLength;
    const entry: CachedAudioChunk = {
      ...raw,
      byteLength,
      lastAccessedAt: Date.now(),
    };
    this.map.set(raw.key, entry);
    this.totalBytes += byteLength;
    this.evictIfNeeded();
  }

  private evictIfNeeded(): void {
    for (const [k, v] of this.map) {
      if (this.map.size <= this.maxEntries && this.totalBytes <= this.maxBytes) break;
      this.map.delete(k);
      this.totalBytes -= v.byteLength;
    }
  }

  async stats(): Promise<{ entries: number; totalBytes: number }> {
    return { entries: this.map.size, totalBytes: this.totalBytes };
  }

  async clear(): Promise<void> {
    this.map.clear();
    this.totalBytes = 0;
  }
}

/**
 * Persistent IndexedDB LRU audio + speech_marks cache for Chrome MV3 Service Worker.
 */
export class IndexedDBAudioCache implements AudioChunkCache {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly maxBytes: number;
  private readonly maxEntries: number;

  constructor(maxBytes = DEFAULT_MAX_BYTES, maxEntries = DEFAULT_MAX_ENTRIES) {
    this.maxBytes = maxBytes;
    this.maxEntries = maxEntries;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('lastAccessedAt', 'lastAccessedAt', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbPromise;
  }

  async get(key: string): Promise<CachedAudioChunk | null> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(key);
      req.onsuccess = () => {
        const entry = req.result as CachedAudioChunk | undefined;
        if (!entry) {
          resolve(null);
          return;
        }
        entry.lastAccessedAt = Date.now();
        store.put(entry);
        resolve(entry);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async set(raw: Omit<CachedAudioChunk, 'byteLength' | 'lastAccessedAt'>): Promise<void> {
    const db = await this.openDb();
    const entry: CachedAudioChunk = {
      ...raw,
      byteLength: raw.audioBytes.byteLength,
      lastAccessedAt: Date.now(),
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    await this.evictIfNeeded();
  }

  private async evictIfNeeded(): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const idx = store.index('lastAccessedAt');
      const items: Array<{ key: string; byteLength: number }> = [];
      let totalBytes = 0;

      const cursorReq = idx.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value as CachedAudioChunk;
          items.push({ key: val.key, byteLength: val.byteLength });
          totalBytes += val.byteLength;
          cursor.continue();
          return;
        }
        let count = items.length;
        for (const item of items) {
          if (count <= this.maxEntries && totalBytes <= this.maxBytes) break;
          store.delete(item.key);
          totalBytes -= item.byteLength;
          count--;
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async stats(): Promise<{ entries: number; totalBytes: number }> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      let entries = 0;
      let totalBytes = 0;
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor) {
          entries++;
          totalBytes += (cursor.value as CachedAudioChunk).byteLength || 0;
          cursor.continue();
        } else {
          resolve({ entries, totalBytes });
        }
      };
      req.onerror = () => reject(req.error);
    });
  }

  async clear(): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

export function createAudioCache(): AudioChunkCache {
  if (typeof indexedDB !== 'undefined') {
    return new IndexedDBAudioCache();
  }
  return new MemoryAudioCache();
}
