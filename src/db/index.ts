import "server-only";
import crypto from "node:crypto";
import path from "node:path";
import { getTableColumns, getTableName, is, SQL, type Table, type InferSelectModel, type InferInsertModel } from "drizzle-orm";
import * as schema from "./schema";
import { DbSetupError, asDbSetupError } from "./errors";
import { firestoreStore, memoryStore, type Store, type Where } from "./store";

/**
 * The app's data layer, on Cloud Firestore.
 *
 * Table definitions in ./schema stay the single description of every record: their property names
 * are the Firestore field names, their defaults are applied on insert, and their types are the
 * types the app works with. Each table is one Firestore collection with the same name.
 */
export type Row<T extends Table> = InferSelectModel<T>;
export type NewRow<T extends Table> = InferInsertModel<T>;
type Match<T extends Table> = { [K in keyof Row<T>]?: Row<T>[K] & (string | number | boolean | null) };

/** Document id per table. Tables with a two-part key get a joined id. */
export function docId(table: Table, r: Record<string, unknown>): string {
  if (table === schema.profiles) return String(r.userId);
  if (table === schema.lessons) return `${r.curriculumVersion}_${r.day}`;
  if (table === schema.dayProgress) return `${r.userId}_${r.day}`;
  if (table === schema.aiCache || table === schema.ttsCache) return String(r.key);
  return String(r.id);
}

/** Fills schema defaults (random uuid, now, literal defaults) and nulls for missing optional fields. */
export function withDefaults<T extends Table>(table: T, values: NewRow<T>): Row<T> {
  const out: Record<string, unknown> = { ...(values as object) };
  for (const [key, c] of Object.entries(getTableColumns(table))) {
    if (out[key] !== undefined) {
      if (c.dataType === "json" && out[key] !== null) out[key] = JSON.parse(JSON.stringify(out[key])); // stored as plain JSON, like jsonb
      continue;
    }
    if (!c.hasDefault) out[key] = null;
    else if (is(c.default, SQL)) out[key] = c.columnType === "PgUUID" ? crypto.randomUUID() : new Date();
    else out[key] = c.default === undefined ? null : structuredClone(c.default);
  }
  return out as Row<T>;
}

function cleanPatch(table: Table, patch: Record<string, unknown>) {
  const cols = getTableColumns(table);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = cols[k]?.dataType === "json" && v !== null ? JSON.parse(JSON.stringify(v)) : v;
  }
  return out;
}

export function createDb(store: Store) {
  const name = (t: Table) => getTableName(t);
  return {
    store,
    async get<T extends Table>(t: T, id: string): Promise<Row<T> | null> {
      return (await store.get(name(t), id)) as Row<T> | null;
    },
    /** The record with this id, only if it belongs to this learner. */
    async getOwned<T extends Table>(t: T, id: string, userId: string): Promise<Row<T> | null> {
      const r = (await store.get(name(t), id)) as (Row<T> & { userId?: unknown }) | null;
      return r && r.userId === userId ? r : null;
    },
    /** Records matching every given field exactly. */
    async find<T extends Table>(t: T, where: Match<T>): Promise<Row<T>[]> {
      return (await store.find(name(t), where as Where)) as Row<T>[];
    },
    /** One record matching every given field, or null. */
    async findOne<T extends Table>(t: T, where: Match<T>): Promise<Row<T> | null> {
      return ((await store.find(name(t), where as Where))[0] as Row<T>) ?? null;
    },
    async insert<T extends Table>(t: T, values: NewRow<T>): Promise<Row<T>> {
      const row = withDefaults(t, values);
      await store.set(name(t), docId(t, row), row);
      return row;
    },
    /** Inserts only if no record has this id yet (like ON CONFLICT DO NOTHING). Returns the row, or null when it existed. */
    async insertIfAbsent<T extends Table>(t: T, values: NewRow<T>): Promise<Row<T> | null> {
      const row = withDefaults(t, values);
      return (await store.create(name(t), docId(t, row), row)) ? row : null;
    },
    /** Inserts or fully replaces the record with this id. */
    async upsert<T extends Table>(t: T, values: NewRow<T>): Promise<Row<T>> {
      const row = withDefaults(t, values);
      await store.set(name(t), docId(t, row), row);
      return row;
    },
    /** Updates fields of one record and returns the updated record (null if it does not exist). */
    async update<T extends Table>(t: T, id: string, patch: Partial<Row<T>>): Promise<Row<T> | null> {
      if (!(await store.update(name(t), id, cleanPatch(t, patch)))) return null;
      return (await store.get(name(t), id)) as Row<T> | null;
    },
    async remove<T extends Table>(t: T, id: string) {
      await store.delete(name(t), id);
    },
    /** Deletes every record matching the fields. Returns the deleted records. */
    async removeWhere<T extends Table>(t: T, where: Match<T>): Promise<Row<T>[]> {
      const rows = (await store.find(name(t), where as Where)) as Row<T>[];
      if (rows.length) await store.bulk(rows.map((r) => ({ col: name(t), id: docId(t, r as Record<string, unknown>) })));
      return rows;
    },
    async bulkUpsert<T extends Table>(t: T, values: NewRow<T>[]) {
      await store.bulk(values.map((v) => { const row = withDefaults(t, v); return { col: name(t), id: docId(t, row as Record<string, unknown>), doc: row as Record<string, unknown> }; }));
    },
  };
}

export type DB = ReturnType<typeof createDb>;

type Holder = { db?: Promise<DB> };
const g = globalThis as unknown as { __frenchSetuDb?: Holder };
const holder: Holder = (g.__frenchSetuDb ??= {});

/**
 * FIREBASE_SERVICE_ACCOUNT holds the service account key JSON (or its base64). With
 * GOOGLE_APPLICATION_CREDENTIALS or FIRESTORE_EMULATOR_HOST, FIREBASE_PROJECT_ID is enough.
 */
export function firebaseConfig(env: Record<string, string | undefined> = process.env): { serviceAccount?: Record<string, string>; projectId?: string } | null {
  const raw = env.FIREBASE_SERVICE_ACCOUNT?.trim();
  if (raw) {
    const json = raw.startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
    let sa: Record<string, string>;
    try { sa = JSON.parse(json); } catch { throw new DbSetupError("FIREBASE_SERVICE_ACCOUNT is not valid JSON. Paste the whole service account key file (or its base64)."); }
    return { serviceAccount: sa, projectId: env.FIREBASE_PROJECT_ID || sa.project_id };
  }
  if (env.FIREBASE_PROJECT_ID && (env.GOOGLE_APPLICATION_CREDENTIALS || env.FIRESTORE_EMULATOR_HOST)) return { projectId: env.FIREBASE_PROJECT_ID };
  return null;
}

async function openStore(): Promise<Store> {
  const cfg = firebaseConfig();
  if (cfg) {
    const { initializeApp, getApps, cert, applicationDefault } = await import("firebase-admin/app");
    const { getFirestore } = await import("firebase-admin/firestore");
    const app = getApps().find((a) => a.name === "french-setu") ?? initializeApp({ credential: cfg.serviceAccount ? cert(cfg.serviceAccount) : applicationDefault(), projectId: cfg.projectId }, "french-setu");
    const fs = getFirestore(app, process.env.FIRESTORE_DATABASE_ID || "(default)");
    try { fs.settings({ ignoreUndefinedProperties: true }); } catch { /* already configured */ }
    return firestoreStore(fs);
  }
  // Hosted serverless platforms have no lasting disk, so the local store cannot work there.
  if (process.env.VERCEL || process.env.NETLIFY || process.env.AWS_LAMBDA_FUNCTION_NAME) {
    throw new DbSetupError("No database is set up. Add FIREBASE_SERVICE_ACCOUNT (the Firebase service account key JSON) to the hosting environment, then redeploy.");
  }
  // Local use, demo mode and tests: in memory, saved to a file unless LOCAL_DB_FILE is "memory://".
  const file = process.env.LOCAL_DB_FILE ?? path.join(process.cwd(), ".data", "local-db.bin");
  return memoryStore(file === "memory://" ? undefined : file);
}

async function connect(): Promise<DB> {
  const db = createDb(await openStore());
  const { seedContent } = await import("@/server/seed");
  await seedContent(db);
  return db;
}

export function getDb(): Promise<DB> {
  if (!holder.db) holder.db = connect().catch((e) => { holder.db = undefined; throw asDbSetupError(e) ?? e; });
  return holder.db;
}

export async function closeDb() {
  const db = await holder.db?.catch(() => undefined);
  holder.db = undefined;
  await db?.store.close();
}

export { schema };
