import { getDb } from "@/db";
import { recordings } from "@/db/schema";
import { authed, HttpError } from "@/server/http";
import { getProfile } from "@/server/auth";

const MAX_BYTES = 950_000; // a few minutes of compressed speech; Firestore documents are capped at 1 MiB
const MAX_PER_USER = 200;
const MIME = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac)(;.*)?$/;

/** Lists the learner's kept recordings (metadata only). */
export const GET = authed(async ({ user }) => {
  const db = await getDb();
  const rows = (await db.find(recordings, { userId: user.id }))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .map((r) => ({ id: r.id, kind: r.kind, ref: r.ref, mime: r.mime, createdAt: r.createdAt }));
  return { recordings: rows };
});

/** Stores a recording only when the learner turned on "keep my recordings". */
export const POST = authed(async ({ req, user }) => {
  const profile = await getProfile(user.id);
  if (!profile?.keepRecordings) throw new HttpError(403, "Keeping recordings is turned off in your settings.");
  const fd = await req.formData();
  const audio = fd.get("audio");
  if (!(audio instanceof Blob)) throw new HttpError(400, "No audio");
  if (audio.size > MAX_BYTES) throw new HttpError(413, "Recording is too long to keep.");
  const mime = audio.type || "audio/webm";
  if (!MIME.test(mime)) throw new HttpError(415, "Unsupported audio type");
  const db = await getDb();
  const existing = await db.find(recordings, { userId: user.id });
  if (existing.length >= MAX_PER_USER) throw new HttpError(409, `You can keep up to ${MAX_PER_USER} recordings. Delete some in Settings first.`);
  const r = await db.insert(recordings, {
    userId: user.id, kind: String(fd.get("kind") ?? "practice").slice(0, 40), ref: String(fd.get("ref") ?? "").slice(0, 200),
    mime: mime.split(";")[0], audio: Buffer.from(await audio.arrayBuffer()),
  });
  return { id: r.id };
});

export const DELETE = authed(async ({ user }) => {
  const db = await getDb();
  await db.removeWhere(recordings, { userId: user.id });
  return { ok: true };
});

