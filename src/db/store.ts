import fs from "node:fs";
import path from "node:path";
import v8 from "node:v8";

/**
 * The storage backends behind the app's data layer: Cloud Firestore in production, and an
 * in-memory store (optionally saved to a local file) for local use, demo mode and tests.
 *
 * Queries are equality-only on purpose. Firestore serves equality filters on any combination of
 * fields from its automatic single-field indexes, so the app needs no composite index setup.
 * Sorting, ranges and counting happen in code on the learner's own (small) set of records.
 */
export type Doc = Record<string, unknown>;
export type Where = Record<string, string | number | boolean | null>;

export interface Store {
  get(col: string, id: string): Promise<Doc | null>;
  find(col: string, where: Where): Promise<Doc[]>;
  /** Writes the whole document, replacing any existing one. */
  set(col: string, id: string, doc: Doc): Promise<void>;
  /** Writes the document only if the id is free. Returns false when it already existed. */
  create(col: string, id: string, doc: Doc): Promise<boolean>;
  /** Changes the given fields of an existing document. Returns false when there is no such document. */
  update(col: string, id: string, patch: Doc): Promise<boolean>;
  delete(col: string, id: string): Promise<void>;
  /** Many writes at once (content seeding, account deletion). */
  bulk(ops: { col: string; id: string; doc?: Doc }[]): Promise<void>;
  close(): Promise<void>;
}

// ───────────────────────── Firestore ─────────────────────────

type Firestore = import("firebase-admin/firestore").Firestore;
type Query = import("firebase-admin/firestore").Query;

/** Converts Firestore values back to plain JS: Timestamp → Date, bytes → Buffer. */
function fromFirestore(v: unknown): unknown {
  if (v === null || typeof v !== "object") return v;
  if (typeof (v as { toDate?: unknown }).toDate === "function" && "seconds" in (v as object)) return (v as { toDate: () => Date }).toDate();
  if (v instanceof Uint8Array) return Buffer.from(v);
  if (Array.isArray(v)) return v.map(fromFirestore);
  const out: Doc = {};
  for (const [k, x] of Object.entries(v)) out[k] = fromFirestore(x);
  return out;
}

/** Firestore document ids cannot contain "/" or be "." / ".."; ids are escaped so any key works. */
export function encodeId(id: string): string {
  const e = id.replace(/%/g, "%25").replace(/\//g, "%2F");
  return e === "." || e === ".." || /^__.*__$/.test(e) ? `%${e}` : e;
}

export function firestoreStore(db: Firestore): Store {
  const ref = (col: string, id: string) => db.collection(col).doc(encodeId(id));
  const read = (snap: { exists: boolean; data(): Doc | undefined }) => (snap.exists ? (fromFirestore(snap.data()) as Doc) : null);
  return {
    async get(col, id) { return read(await ref(col, id).get()); },
    async find(col, where) {
      let q: Query = db.collection(col);
      for (const [k, v] of Object.entries(where)) q = q.where(k, "==", v);
      return (await q.get()).docs.map((d) => fromFirestore(d.data()) as Doc);
    },
    async set(col, id, doc) { await ref(col, id).set(doc); },
    async create(col, id, doc) {
      try { await ref(col, id).create(doc); return true; } catch (e) {
        if ((e as { code?: number }).code === 6 /* ALREADY_EXISTS */) return false;
        throw e;
      }
    },
    async update(col, id, patch) {
      try { await ref(col, id).update(patch); return true; } catch (e) {
        if ((e as { code?: number }).code === 5 /* NOT_FOUND */) return false;
        throw e;
      }
    },
    async delete(col, id) { await ref(col, id).delete(); },
    async bulk(ops) {
      const w = db.bulkWriter();
      for (const o of ops) { const r = ref(o.col, o.id); void (o.doc ? w.set(r, o.doc) : w.delete(r)); }
      await w.close();
    },
    async close() { await db.terminate(); },
  };
}

// ───────────────────────── In-memory (local / tests) ─────────────────────────

const matches = (d: Doc, where: Where) => Object.entries(where).every(([k, v]) => (d[k] ?? null) === v);

/** Plain in-memory store. With a file path, it is loaded from and saved to that file (v8 format keeps Dates and Buffers). */
export function memoryStore(file?: string): Store {
  let data = new Map<string, Map<string, Doc>>();
  if (file && fs.existsSync(file)) {
    try { data = v8.deserialize(fs.readFileSync(file)) as typeof data; } catch { /* unreadable: start empty */ }
  }
  let saveTimer: NodeJS.Timeout | undefined;
  const save = () => {
    if (!file) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, v8.serialize(data)); }, 50);
    saveTimer.unref?.();
  };
  const col = (c: string) => { let m = data.get(c); if (!m) data.set(c, (m = new Map())); return m; };
  const clone = <T>(x: T): T => v8.deserialize(v8.serialize(x)) as T;
  return {
    async get(c, id) { const d = col(c).get(id); return d ? clone(d) : null; },
    async find(c, where) { return [...col(c).values()].filter((d) => matches(d, where)).map(clone); },
    async set(c, id, doc) { col(c).set(id, clone(doc)); save(); },
    async create(c, id, doc) { if (col(c).has(id)) return false; col(c).set(id, clone(doc)); save(); return true; },
    async update(c, id, patch) {
      const d = col(c).get(id);
      if (!d) return false;
      col(c).set(id, { ...d, ...clone(patch) }); save(); return true;
    },
    async delete(c, id) { col(c).delete(id); save(); },
    async bulk(ops) { for (const o of ops) { if (o.doc) col(o.col).set(o.id, clone(o.doc)); else col(o.col).delete(o.id); } save(); },
    async close() {
      if (file && saveTimer) { clearTimeout(saveTimer); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, v8.serialize(data)); }
    },
  };
}
