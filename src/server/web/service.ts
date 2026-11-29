import "server-only";
import { getDb } from "@/db";
import { savedWords, webResources } from "@/db/schema";
import { getProfile } from "../auth";
import { learnerState } from "../learner";
import { HttpError } from "../http";
import { aiProvider } from "../providers/config";
import { AiUnavailable, aiLesson, ruleLesson, type WebLesson } from "./lesson";

export async function learnerLevel(userId: string) {
  const p = await getProfile(userId);
  if (!p) return "A1";
  const d = (await learnerState(userId, p)).todayDay;
  return d <= 30 ? "A1" : d <= 60 ? "A2" : d <= 90 ? "B1" : "B2";
}

export type SourceIn = { origin: "search" | "url" | "pasted"; url?: string | null; title: string; publisher?: string | null; publishedAt?: string | null; text: string };

export async function buildAndSave(userId: string, src: SourceIn, useAi: boolean) {
  const level = await learnerLevel(userId);
  const db = await getDb();
  const saved = new Set((await db.find(savedWords, { userId })).map((w) => w.fr.toLowerCase()));
  let lesson: WebLesson = await ruleLesson(src.text, level, saved);
  let note: string | undefined;
  if (useAi && aiProvider() !== "demo") {
    try { lesson = await aiLesson(userId, src.text, level, lesson); } catch (e) { if (!(e instanceof AiUnavailable)) throw e; note = `${e.message} Showing the rule-based study kit instead.`; }
  }
  // Only a short excerpt is stored; the full text stays with the publisher (the link is kept).
  const row = await db.insert(webResources, {
    userId, url: src.url ?? null, title: src.title.slice(0, 200), publisher: src.publisher ?? null, publishedAt: src.publishedAt ?? null,
    excerpt: src.text.slice(0, src.origin === "pasted" ? 4000 : 600), origin: src.origin, difficultyEstimate: lesson.estimate.level, lesson, lessonProvider: lesson.provider,
  });
  return { id: row.id, lesson, note, level };
}

export async function savedResources(userId: string) {
  const db = await getDb();
  return (await db.find(webResources, { userId }))
    .sort((a, b) => b.retrievedAt.getTime() - a.retrievedAt.getTime()).slice(0, 50)
    .map((r) => ({ id: r.id, title: r.title, url: r.url, publisher: r.publisher, origin: r.origin, difficultyEstimate: r.difficultyEstimate, retrievedAt: r.retrievedAt }));
}

export async function savedResource(userId: string, id: string) {
  const db = await getDb();
  const r = await db.getOwned(webResources, id, userId);
  if (!r) throw new HttpError(404, "Not found");
  return r;
}
