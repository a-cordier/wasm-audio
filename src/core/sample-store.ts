/*
 * Copyright (C) 2020 Antoine CORDIER
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *         http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * The app's sample bytes, content-addressed in IndexedDB (the first — and
 * only — IndexedDB code in the app; everything else lives in localStorage,
 * which is strings-only and far too small for audio).
 *
 * A record holds the ORIGINAL ENCODED FILE (wav/mp3/...), never decoded
 * PCM: encoded bytes are what exports embed and what IDB keeps small;
 * decoding (and resampling to the context rate) happens on every load via
 * decodeAudioData. The id is the SHA-256 of the bytes, so the same file
 * loaded twice — or referenced by two slots, or by ten presets — is ONE
 * record, and ids never collide. That is also why nothing here deletes:
 * eject/forgetPersisted must leave samples alone (another slot or a saved
 * preset may reference them). Garbage collection is a future sample-manager
 * item, deliberately out of v1.
 */

import { FACTORY_SAMPLES } from "./factory-samples";

export interface SampleRecord {
  id: string; // SHA-256 hex of bytes
  name: string; // original file name (display only)
  type: string; // MIME type as uploaded
  bytes: ArrayBuffer; // the encoded file, as uploaded
  size: number;
}

/** Encoded-size ceiling: past this the LCD reads TOO BIG and nothing stores. */
export const MAX_SAMPLE_BYTES = 16 * 1024 * 1024;

const DB_NAME = "wasm-audio";
const DB_VERSION = 1;
const STORE = "samples";

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null; // a later call may retry (e.g. transient quota UI)
        reject(req.error ?? new Error("indexedDB open failed"));
      };
    });
  }
  return dbPromise;
}

function requestAsPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("indexedDB request failed"));
  });
}

export async function hashBytes(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Store a sample's encoded bytes. Content-addressed: re-putting identical
 * bytes is a no-op that returns the same id (the name of the FIRST upload
 * wins — it's display-only).
 */
export async function putSampleBytes(bytes: ArrayBuffer, name: string, type: string): Promise<SampleRecord> {
  const id = await hashBytes(bytes);
  const db = await openDb();
  const existing = await requestAsPromise<SampleRecord | undefined>(
    db.transaction(STORE, "readonly").objectStore(STORE).get(id),
  );
  if (existing) return existing;
  const record: SampleRecord = { id, name, type, bytes, size: bytes.byteLength };
  await requestAsPromise(db.transaction(STORE, "readwrite").objectStore(STORE).put(record));
  return record;
}

export async function putSampleFile(file: File): Promise<SampleRecord> {
  const bytes = await file.arrayBuffer();
  return putSampleBytes(bytes, file.name, file.type);
}

export async function getSample(id: string): Promise<SampleRecord | null> {
  const db = await openDb();
  const rec = await requestAsPromise<SampleRecord | undefined>(
    db.transaction(STORE, "readonly").objectStore(STORE).get(id),
  );
  if (rec) return rec;
  return healFactorySample(id);
}

/**
 * A store miss on a factory id fetches the shipped file from the app's own
 * origin, verifies its content hash and heals it into the store — after
 * which the sample behaves exactly like an upload. Misses on anything else
 * stay misses ("MISSING", healable by a preset import).
 */
async function healFactorySample(id: string): Promise<SampleRecord | null> {
  const entry = FACTORY_SAMPLES.find((s) => s.id === id);
  if (!entry) return null;
  try {
    const base = (import.meta as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? "/";
    const res = await fetch(`${base}${entry.file}`);
    if (!res.ok) return null;
    const bytes = await res.arrayBuffer();
    if ((await hashBytes(bytes)) !== id) {
      console.warn(`sample store: shipped ${entry.file} does not match its manifest hash`);
      return null;
    }
    return putSampleBytes(bytes, entry.name, "audio/wav");
  } catch (err) {
    console.warn(`sample store: factory fetch failed for ${entry.file}`, err);
    return null;
  }
}

export async function hasSample(id: string): Promise<boolean> {
  return (await getSample(id)) !== null;
}

// --- base64, for preset-bundle embedding (chunked: spread-call limits) ---

export function bytesToBase64(bytes: ArrayBuffer): string {
  const u8 = new Uint8Array(bytes);
  let s = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < u8.length; i += CHUNK) {
    s += String.fromCharCode(...u8.subarray(i, i + CHUNK));
  }
  return btoa(s);
}

export function base64ToBytes(data: string): ArrayBuffer {
  const bin = atob(data);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8.buffer;
}
