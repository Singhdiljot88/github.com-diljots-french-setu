import { getDb } from "@/db";
import { webResources } from "@/db/schema";
import { authed } from "@/server/http";
import { savedResource } from "@/server/web/service";

export const GET = authed<{ id: string }>(async ({ user, params }) => savedResource(user.id, params.id));
export const DELETE = authed<{ id: string }>(async ({ user, params }) => {
  const db = await getDb();
  if (await db.getOwned(webResources, params.id, user.id)) await db.remove(webResources, params.id);
  return { ok: true };
});
