/**
 * Save format: JSON envelope { format, version, savedAt, checksum, state }.
 * Typed arrays are stored as {"__ta": kind, "b": base64} (u8 arrays are run-length
 * encoded when smaller); non-finite numbers as {"__num": "NaN" | "Infinity" | "-Infinity"}.
 */
import { hashString } from '../core/geometry';
import { GRID_CELLS, SAVE_VERSION, TERRAIN_RES, type GameState } from '../core/types';

export interface SerializedSave {
  format: 'metropolis-save';
  version: number;
  savedAt: number;
  checksum: string;
  state: unknown;
}

export const AUTOSAVE_SLOT = 'autosave';
const KEY = 'metropolis.save.';
const META = 'metropolis.meta.';
const BAK = 'metropolis.bak.';

/* ------------------------------ base64 ------------------------------ */

const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const REV = new Int16Array(128).fill(-1);
for (let i = 0; i < 64; i++) REV[ABC.charCodeAt(i)] = i;

export function bytesToBase64(bytes: Uint8Array): string {
  const out: string[] = [];
  let chunk = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const rest = bytes.length - i;
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    chunk += ABC[n >> 18] + ABC[(n >> 12) & 63] + (rest > 1 ? ABC[(n >> 6) & 63] : '=') + (rest > 2 ? ABC[n & 63] : '=');
    if (chunk.length >= 8192) {
      out.push(chunk);
      chunk = '';
    }
  }
  out.push(chunk);
  return out.join('');
}

export function base64ToBytes(text: string): Uint8Array {
  if (text.length % 4 !== 0) throw new Error('Corrupted save: bad base64 length.');
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((text.length / 4) * 3 - pad);
  let o = 0;
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < text.length - pad; i++) {
    const v = REV[text.charCodeAt(i)] ?? -1;
    if (v < 0) throw new Error('Corrupted save: bad base64 data.');
    buffer = ((buffer << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[o++] = (buffer >> bits) & 255;
    }
  }
  return out;
}

/* --------------------------- typed arrays --------------------------- */

const KINDS = {
  f32: Float32Array,
  f64: Float64Array,
  u8: Uint8Array,
  u16: Uint16Array,
  u32: Uint32Array,
  i8: Int8Array,
  i16: Int16Array,
  i32: Int32Array,
} as const;
type Kind = keyof typeof KINDS;

function rleEncode(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < data.length; ) {
    let n = 1;
    while (n < 255 && i + n < data.length && data[i + n] === data[i]) n++;
    out.push(n, data[i]);
    i += n;
    if (out.length >= data.length) return data; // not worth it
  }
  return Uint8Array.from(out);
}

function rleDecode(data: Uint8Array): Uint8Array {
  let total = 0;
  for (let i = 0; i < data.length; i += 2) total += data[i];
  const out = new Uint8Array(total);
  let o = 0;
  for (let i = 0; i < data.length; i += 2) {
    out.fill(data[i + 1], o, o + data[i]);
    o += data[i];
  }
  return out;
}

function replacer(_key: string, value: unknown): unknown {
  if (typeof value === 'number' && !Number.isFinite(value)) return { __num: String(value) };
  if (ArrayBuffer.isView(value)) {
    const kind = (Object.keys(KINDS) as Kind[]).find((k) => value instanceof KINDS[k]);
    if (!kind) throw new Error('Unsupported typed array in game state.');
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    if (kind === 'u8') {
      const packed = rleEncode(bytes);
      if (packed !== bytes) return { __ta: 'u8', e: 'rle', b: bytesToBase64(packed) };
    }
    return { __ta: kind, b: bytesToBase64(bytes) };
  }
  return value;
}

function reviver(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const v = value as { __ta?: string; b?: unknown; e?: string; __num?: string };
  if (typeof v.__num === 'string') return Number(v.__num);
  if (typeof v.__ta === 'string') {
    const Ctor = KINDS[v.__ta as Kind];
    if (!Ctor || typeof v.b !== 'string') throw new Error('Corrupted save: unknown array encoding.');
    let bytes = base64ToBytes(v.b);
    if (v.e === 'rle') bytes = rleDecode(bytes);
    if (bytes.byteLength % Ctor.BYTES_PER_ELEMENT) throw new Error('Corrupted save: truncated array.');
    return new Ctor(bytes.buffer as ArrayBuffer, 0, bytes.byteLength / Ctor.BYTES_PER_ELEMENT);
  }
  return value;
}

/* --------------------------- serialization -------------------------- */

const checksumOf = (body: string): string => hashString(body).toString(16).padStart(8, '0');

export function serializeState(state: GameState): string {
  const body = JSON.stringify(state, replacer);
  const head = `{"format":"metropolis-save","version":${SAVE_VERSION},"savedAt":${Date.now()},"checksum":"${checksumOf(body)}","state":`;
  return `${head}${body}}`;
}

/** migrations[n] upgrades a raw (still encoded) state from version n to n + 1. */
export const SAVE_MIGRATIONS: Record<number, (state: Record<string, unknown>) => Record<string, unknown>> = {};

function validateState(state: GameState): void {
  const bad = (what: string): never => {
    throw new Error(`Corrupted save: ${what}.`);
  };
  if (!state || typeof state !== 'object') bad('missing city data');
  for (const key of ['roads', 'buildings', 'districts', 'decorations'] as const) {
    if (!Array.isArray(state[key])) bad(`"${key}" is missing`);
  }
  const objects = ['time', 'weather', 'terrain', 'zones', 'transport', 'traffic', 'citizens', 'municipal', 'services', 'environment', 'stats', 'milestones', 'settings', 'revisions'] as const;
  for (const key of objects) {
    if (!state[key] || typeof state[key] !== 'object') bad(`"${key}" is missing`);
  }
  if (typeof state.cityName !== 'string' || typeof state.mode !== 'string' || typeof state.seed !== 'number') bad('city header is invalid');
  const n = TERRAIN_RES * TERRAIN_RES;
  if (!(state.terrain.heights instanceof Float32Array) || state.terrain.heights.length !== n) bad('terrain heights are invalid');
  if (!(state.terrain.materials instanceof Uint8Array) || state.terrain.materials.length !== n) bad('terrain materials are invalid');
  if (!(state.zones.cells instanceof Uint8Array) || state.zones.cells.length !== GRID_CELLS * GRID_CELLS) bad('zone grid is invalid');
}

export function deserializeState(json: string): GameState {
  let envelope: SerializedSave;
  try {
    envelope = JSON.parse(json) as SerializedSave;
  } catch {
    throw new Error('Corrupted save: not valid JSON.');
  }
  if (!envelope || envelope.format !== 'metropolis-save') throw new Error('Not a METROPOLIS save file.');
  const version = envelope.version;
  if (!Number.isInteger(version) || version < 1) throw new Error('Unsupported save version.');
  if (version > SAVE_VERSION) throw new Error(`Save version ${version} is newer than this game supports (${SAVE_VERSION}).`);
  if (!envelope.state || typeof envelope.state !== 'object') throw new Error('Corrupted save: missing city data.');
  const body = JSON.stringify(envelope.state);
  if (checksumOf(body) !== envelope.checksum) throw new Error('Corrupted save: checksum mismatch.');
  let raw = envelope.state as Record<string, unknown>;
  for (let v = version; v < SAVE_VERSION; v++) {
    const migrate = SAVE_MIGRATIONS[v];
    if (!migrate) throw new Error(`No migration available from save version ${v}.`);
    raw = migrate(raw);
  }
  const state = JSON.parse(JSON.stringify(raw), reviver) as GameState;
  validateState(state);
  state.version = SAVE_VERSION;
  return state;
}

export function exportState(state: GameState): string {
  return serializeState(state);
}

export function importState(json: string): GameState {
  return deserializeState(json.trim());
}

/* ------------------------------ storage ----------------------------- */

function storage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Copies the current save of a slot to its backup (ignored when storage is full). */
export function backupCurrentSave(slot: string): void {
  const s = storage();
  if (!s) return;
  try {
    const current = s.getItem(KEY + slot);
    if (current === null) return;
    deserializeState(current); // never replace a good backup with a corrupt save
    s.setItem(BAK + slot, current);
  } catch {
    /* quota or corrupt current save — keep the old backup */
  }
}

export function saveToLocalStorage(
  state: GameState,
  slot: string = AUTOSAVE_SLOT,
): { ok: true; slot: string; bytes: number } | { ok: false; error: string } {
  const s = storage();
  if (!s) return { ok: false, error: 'Browser storage is not available.' };
  try {
    const json = serializeState(state);
    backupCurrentSave(slot);
    try {
      s.setItem(KEY + slot, json);
    } catch {
      s.removeItem(BAK + slot); // free space and retry once
      s.setItem(KEY + slot, json);
    }
    try {
      const meta = {
        savedAt: Date.now(),
        cityName: state.cityName,
        population: state.stats?.population ?? 0,
        funds: state.municipal?.finance?.funds ?? 0,
        mode: state.mode,
        bytes: json.length,
      };
      s.setItem(META + slot, JSON.stringify(meta));
    } catch {
      s.removeItem(META + slot);
    }
    return { ok: true, slot, bytes: json.length };
  } catch (err) {
    const quota = err instanceof Error && /quota/i.test(`${err.name} ${err.message}`);
    return { ok: false, error: quota ? 'Storage is full. Delete an old save or export to a file.' : `Save failed: ${message(err)}` };
  }
}

export function loadFromLocalStorage(
  slot: string = AUTOSAVE_SLOT,
): { ok: true; state: GameState; fromBackup?: boolean } | { ok: false; error: string } {
  const s = storage();
  if (!s) return { ok: false, error: 'Browser storage is not available.' };
  const main = s.getItem(KEY + slot);
  const backup = s.getItem(BAK + slot);
  if (main === null && backup === null) return { ok: false, error: `No save found in slot "${slot}".` };
  let error = 'Save is missing.';
  if (main !== null) {
    try {
      return { ok: true, state: deserializeState(main) };
    } catch (err) {
      error = message(err);
    }
  }
  if (backup !== null) {
    try {
      return { ok: true, state: deserializeState(backup), fromBackup: true };
    } catch {
      /* report the primary error */
    }
  }
  return { ok: false, error };
}

export function listSaveSlots(): { slot: string; savedAt: number; cityName: string; population: number; funds: number; mode: string; bytes: number }[] {
  const s = storage();
  if (!s) return [];
  const slots: string[] = [];
  for (let i = 0; i < s.length; i++) {
    const key = s.key(i);
    if (key?.startsWith(KEY)) slots.push(key.slice(KEY.length));
  }
  return slots
    .map((slot) => {
      const info = { slot, savedAt: 0, cityName: '(unreadable save)', population: 0, funds: 0, mode: 'unknown', bytes: 0 };
      try {
        const meta = s.getItem(META + slot);
        if (meta) return { ...info, ...(JSON.parse(meta) as object), slot };
        const json = s.getItem(KEY + slot)!;
        const env = JSON.parse(json) as { savedAt: number; state: GameState };
        return {
          slot,
          savedAt: env.savedAt,
          cityName: env.state.cityName,
          population: env.state.stats?.population ?? 0,
          funds: env.state.municipal?.finance?.funds ?? 0,
          mode: env.state.mode,
          bytes: json.length,
        };
      } catch {
        return info;
      }
    })
    .sort((a, b) => b.savedAt - a.savedAt);
}

export function deleteSaveSlot(slot: string): boolean {
  const s = storage();
  if (!s) return false;
  const existed = s.getItem(KEY + slot) !== null || s.getItem(BAK + slot) !== null;
  for (const prefix of [KEY, META, BAK]) s.removeItem(prefix + slot);
  return existed;
}
