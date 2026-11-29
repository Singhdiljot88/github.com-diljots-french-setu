import "server-only";
import { getDb } from "@/db";
import { writingDrafts, writingFeedback, writingRevisions } from "@/db/schema";
import { wordCount } from "@/lib/text";
import { HttpError } from "./http";

const REVISION_EVERY_MS = 2 * 60_000;
const GRACE_MS = 5_000;

export type Draft = typeof writingDrafts.$inferSelect;

const byNewest = <K extends string>(k: K) => (a: Record<K, Date>, b: Record<K, Date>) => b[k].getTime() - a[k].getTime();

export async function getOrCreateDraft(userId: string, o: { taskType: string; taskRef: string; mode: "learn" | "practice" | "exam"; timeLimitSec?: number | null }) {
  const db = await getDb();
  const [existing] = (await db.find(writingDrafts, { userId, taskRef: o.taskRef, mode: o.mode })).sort(byNewest("updatedAt"));
  if (existing) return finalizeIfExpired(existing);
  return db.insert(writingDrafts, {
    userId, taskType: o.taskType, taskRef: o.taskRef, mode: o.mode,
    timeLimitSec: o.timeLimitSec ?? null, timerStartedAt: o.timeLimitSec ? new Date() : null,
  });
}

export function deadline(d: Draft): Date | null {
  return d.timerStartedAt && d.timeLimitSec ? new Date(d.timerStartedAt.getTime() + d.timeLimitSec * 1000) : null;
}

/** A timed draft past its deadline is submitted automatically with whatever was last saved. */
export async function finalizeIfExpired(d: Draft): Promise<Draft> {
  const dl = deadline(d);
  if (d.status === "draft" && dl && Date.now() > dl.getTime() + GRACE_MS) {
    const db = await getDb();
    const u = (await db.update(writingDrafts, d.id, { status: "submitted", updatedAt: new Date() }))!;
    await db.insert(writingRevisions, { draftId: d.id, userId: d.userId, text: d.text, reason: "submit" });
    return u;
  }
  return d;
}

export async function loadDraft(userId: string, id: string) {
  const db = await getDb();
  const d = await db.get(writingDrafts, id);
  if (!d || d.userId !== userId) throw new HttpError(404, "Draft not found");
  return finalizeIfExpired(d);
}

export async function saveDraft(userId: string, id: string, text: string, reason: "autosave" | "manual") {
  const d = await loadDraft(userId, id);
  if (d.status === "submitted") throw new HttpError(409, "This text has been submitted. Start a new attempt to keep editing.");
  const dl = deadline(d);
  if (dl && Date.now() > dl.getTime() + GRACE_MS) throw new HttpError(409, "Time is up — the text was submitted.");
  const db = await getDb();
  const now = new Date();
  const u = (await db.update(writingDrafts, d.id, { text, wordCount: wordCount(text), updatedAt: now }))!;
  const [lastRev] = (await db.find(writingRevisions, { draftId: d.id })).sort(byNewest("createdAt"));
  if (reason === "manual" || !lastRev || now.getTime() - lastRev.createdAt.getTime() > REVISION_EVERY_MS) {
    if (!lastRev || lastRev.text !== text) await db.insert(writingRevisions, { draftId: d.id, userId, text, reason });
  }
  return u;
}

export async function submitDraft(userId: string, id: string, text?: string) {
  let d = await loadDraft(userId, id);
  if (d.status === "draft" && text !== undefined) {
    const dl = deadline(d);
    if (!dl || Date.now() <= dl.getTime() + GRACE_MS) d = await saveDraft(userId, id, text, "manual");
  }
  const db = await getDb();
  if (d.status === "draft") {
    d = (await db.update(writingDrafts, d.id, { status: "submitted", updatedAt: new Date() }))!;
  }
  const rev = await db.insert(writingRevisions, { draftId: d.id, userId, text: d.text, reason: "submit" });
  return { draft: d, revisionId: rev.id };
}

/** Start a fresh attempt from a submitted text (for "study corrections, then retry"). */
export async function retryDraft(userId: string, id: string, startText?: string) {
  const d = await loadDraft(userId, id);
  const db = await getDb();
  const n = await db.insert(writingDrafts, { userId, taskType: d.taskType, taskRef: d.taskRef, mode: d.mode === "exam" ? "practice" : d.mode, text: startText ?? d.text, wordCount: wordCount(startText ?? d.text) });
  await db.insert(writingRevisions, { draftId: n.id, userId, text: n.text, reason: "retry" });
  return n;
}

export async function draftHistory(userId: string, id: string) {
  const db = await getDb();
  await loadDraft(userId, id);
  const revisions = (await db.find(writingRevisions, { draftId: id, userId })).sort(byNewest("createdAt")).slice(0, 50);
  const feedback = (await db.find(writingFeedback, { draftId: id, userId })).sort(byNewest("createdAt"));
  return { revisions, feedback };
}
