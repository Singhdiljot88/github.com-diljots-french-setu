import "server-only";
import { getDb } from "@/db";
import * as t from "@/db/schema";
import { destroySession, verifyPassword } from "./auth";
import { HttpError } from "./http";

/** Every table that holds a learner's own data, keyed by its user_id column. */
const USER_TABLES = {
  profile: t.profiles, dayProgress: t.dayProgress, studyLog: t.studyLog, attempts: t.attempts,
  savedWords: t.savedWords, reviewCards: t.reviewCards, reviewLogs: t.reviewLogs,
  writingDrafts: t.writingDrafts, writingRevisions: t.writingRevisions, writingFeedback: t.writingFeedback,
  speakingSessions: t.speakingSessions, mistakes: t.mistakes, mockAttempts: t.mockAttempts,
  checkpointReports: t.checkpointReports, webResources: t.webResources, contentReports: t.contentReports, aiUsage: t.aiUsage,
} as const;

/** Everything stored about the learner, as JSON. Audio recordings are listed without their audio bytes. */
export async function exportUserData(userId: string) {
  const db = await getDb();
  const user = await db.get(t.users, userId);
  const u = user ? { id: user.id, email: user.email, isGuest: user.isGuest, createdAt: user.createdAt } : undefined;
  const data: Record<string, unknown> = {};
  for (const [name, table] of Object.entries(USER_TABLES)) {
    data[name] = await db.find(table, { userId });
  }
  data.recordings = (await db.find(t.recordings, { userId })).map((r) => ({ id: r.id, kind: r.kind, ref: r.ref, mime: r.mime, createdAt: r.createdAt }));
  return {
    format: "french-setu-export", version: 1, exportedAt: new Date().toISOString(),
    notes: [
      "Your password is not included (only a one-way hash is stored, and it is left out).",
      "Recordings are listed without audio. Download them individually from Settings before deleting your account if you want them.",
    ],
    account: u, ...data,
  };
}

/** Deletes the account and every record that belongs to it. */
export async function deleteAccount(userId: string, o: { confirm: string; password?: string }) {
  const db = await getDb();
  const u = await db.get(t.users, userId);
  if (!u) throw new HttpError(404, "Account not found");
  if (o.confirm.trim().toLowerCase() !== "delete") throw new HttpError(400, "Type DELETE to confirm.");
  if (!u.isGuest && !(o.password && (await verifyPassword(o.password, u.passwordHash)))) throw new HttpError(403, "The password is not correct.");
  await deleteUserRecords(userId);
  await destroySession();
}

/** Removes everything stored for a learner: every table keyed by userId, their sessions, recordings and account. */
export async function deleteUserRecords(userId: string) {
  const db = await getDb();
  for (const table of [...Object.values(USER_TABLES), t.recordings, t.sessions]) await db.removeWhere(table, { userId });
  await db.removeWhere(t.aiCache, { userId });
  await db.remove(t.users, userId);
}
