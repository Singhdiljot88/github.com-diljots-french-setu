import { getDb } from "@/db";
import { profiles, recordings } from "@/db/schema";
import { authed, body, HttpError } from "@/server/http";
import { ProfileInput, ProfilePatch } from "@/server/profile-schema";

export const GET = authed(async ({ user }) => {
  const db = await getDb();
  return { profile: await db.get(profiles, user.id) };
});

/** Onboarding: create or replace the profile. */
export const POST = authed(async ({ req, user }) => {
  const input = await body(req, ProfileInput);
  const db = await getDb();
  const values = { ...input, examDate: input.examDate ?? null, examVariantConfirmed: true, userId: user.id, onboardedAt: new Date(), updatedAt: new Date() };
  const existing = await db.get(profiles, user.id);
  if (existing) await db.update(profiles, user.id, values);
  else await db.insert(profiles, values);
  return { ok: true };
});

/** Settings: partial update. Turning off "keep recordings" deletes stored recordings. */
export const PATCH = authed(async ({ req, user }) => {
  const patch = await body(req, ProfilePatch);
  const db = await getDb();
  if (!(await db.update(profiles, user.id, { ...patch, updatedAt: new Date() }))) throw new HttpError(404, "Profile not found");
  if (patch.keepRecordings === false) await db.removeWhere(recordings, { userId: user.id });
  return { ok: true };
});
