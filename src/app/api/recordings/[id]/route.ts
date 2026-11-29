import { getDb } from "@/db";
import { recordings } from "@/db/schema";
import { authed, HttpError } from "@/server/http";

export const GET = authed<{ id: string }>(async ({ user, params }) => {
  const db = await getDb();
  const r = await db.getOwned(recordings, params.id, user.id);
  if (!r) throw new HttpError(404, "Recording not found");
  return new Response(new Uint8Array(r.audio), { headers: { "content-type": r.mime, "cache-control": "private, no-store" } });
});

export const DELETE = authed<{ id: string }>(async ({ user, params }) => {
  const db = await getDb();
  if (await db.getOwned(recordings, params.id, user.id)) await db.remove(recordings, params.id);
  return { ok: true };
});
