/**
 * One-off copy of ShabdSetu data from Postgres (Supabase) into Cloud Firestore.
 *
 * Input: a folder with one JSON file per table (<table>.json, an array of rows with the Postgres
 * column names), with timestamps as ISO strings and bytea columns as base64 strings.
 *
 *   FIREBASE_SERVICE_ACCOUNT="$(cat key.json)" npx tsx --conditions=react-server scripts/copy-to-firestore.ts <export-dir> [--dry-run] [--verify]
 *
 * Documents keep their Postgres ids and use the same field names and document ids as the app,
 * so a re-run overwrites with the same data (used for the final top-up right before cutover).
 * It never deletes anything, in Firestore or in Postgres.
 */
import fs from "node:fs";
import path from "node:path";
import { getTableColumns, getTableName, is, type Table } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "../src/db/schema";
import { docId, firebaseConfig } from "../src/db";
import { firestoreStore, type Doc, type Store } from "../src/db/store";

const TABLES: Table[] = Object.values(schema).filter((v) => is(v, PgTable)) as Table[];

/** One Postgres row → the document the app reads: property names, Dates, Buffers. */
export function toDoc(table: Table, row: Record<string, unknown>): Doc {
  const out: Doc = {};
  for (const [key, c] of Object.entries(getTableColumns(table))) {
    const v = row[c.name];
    if (v === null || v === undefined) out[key] = null;
    else if (c.columnType === "PgTimestamp") out[key] = new Date(String(v));
    else if (c.columnType === "PgCustomColumn") out[key] = Buffer.from(String(v), "base64"); // bytea
    else if (c.columnType === "PgReal" || c.columnType === "PgInteger") out[key] = Number(v);
    else out[key] = v;
  }
  // Per-learner AI cache entries are keyed "u:<userId>:…"; the app now also stores the userId field.
  if (table === schema.aiCache && out.userId == null) out.userId = /^u:([0-9a-f-]{36}):/.exec(String(out.key))?.[1] ?? null;
  return out;
}

function readExport(dir: string, table: Table): Record<string, unknown>[] | null {
  const file = path.join(dir, `${getTableName(table)}.json`);
  return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>[]) : null;
}

async function openStore(): Promise<Store> {
  const cfg = firebaseConfig();
  if (!cfg) throw new Error("Set FIREBASE_SERVICE_ACCOUNT (or FIREBASE_PROJECT_ID with FIRESTORE_EMULATOR_HOST).");
  const { initializeApp, cert, applicationDefault } = await import("firebase-admin/app");
  const { getFirestore } = await import("firebase-admin/firestore");
  const app = initializeApp({ credential: cfg.serviceAccount ? cert(cfg.serviceAccount) : applicationDefault(), projectId: cfg.projectId });
  return firestoreStore(getFirestore(app));
}

async function main() {
  const [dir, ...flags] = process.argv.slice(2);
  if (!dir) throw new Error("usage: copy-to-firestore.ts <export-dir> [--dry-run] [--verify]");
  const dry = flags.includes("--dry-run");
  const store = dry ? null : await openStore();
  let ok = true;
  for (const table of TABLES) {
    const name = getTableName(table);
    const rows = readExport(dir, table);
    if (!rows) { console.log(`skip ${name}: no export file`); continue; }
    const docs = rows.map((r) => toDoc(table, r));
    const ids = new Set(docs.map((d) => docId(table, d)));
    if (ids.size !== docs.length) { console.log(`FAIL ${name}: ${docs.length - ids.size} duplicate document ids`); ok = false; continue; }
    if (flags.includes("--verify") && store) {
      // Every exported row must exist in Firestore with the same field values.
      let missing = 0, differ = 0;
      for (const d of docs) {
        const got = await store.get(name, docId(table, d));
        if (!got) missing++;
        else if (JSON.stringify(normalise(got)) !== JSON.stringify(normalise(d))) differ++;
      }
      const good = missing === 0 && differ === 0;
      if (!good) ok = false;
      console.log(`${good ? "ok  " : "FAIL"} ${name.padEnd(20)} rows=${docs.length} missing=${missing} different=${differ}`);
      continue;
    }
    if (store) await store.bulk(docs.map((d) => ({ col: name, id: docId(table, d), doc: d })));
    console.log(`${dry ? "[dry] " : ""}${name}: ${docs.length} rows${dry ? " would be copied" : " copied"}`);
  }
  await store?.close();
  process.exit(ok ? 0 : 1);
}

/** Key-sorted, Dates as ISO and Buffers as base64, so two documents compare by value. */
function normalise(v: unknown): unknown {
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v)) return v.toString("base64");
  if (Array.isArray(v)) return v.map(normalise);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, normalise((v as Record<string, unknown>)[k])]));
  return v;
}

main().catch((e) => { console.error(e); process.exit(1); });
