import "server-only";
import { getDb } from "@/db";
import { mistakes, type MistakeCategory, type Skill } from "@/db/schema";
import { checkAnswer } from "@/lib/text";
import { HttpError } from "./http";
import { recordAttempt } from "./progress";

export type Mistake = typeof mistakes.$inferSelect;

export const CATEGORY_SKILL: Record<MistakeCategory, Skill> = {
  grammar: "grammar", spelling: "writing", gender: "grammar", agreement: "grammar", tense: "grammar",
  vocabulary: "vocabulary", organization: "writing", comprehension: "reading", pronunciation: "pronunciation",
};

export async function listMistakes(userId: string) {
  const db = await getDb();
  return (await db.find(mistakes, { userId })).sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime()).slice(0, 1000);
}

async function load(userId: string, id: string) {
  const db = await getDb();
  const m = await db.get(mistakes, id);
  if (!m || m.userId !== userId) throw new HttpError(404, "Mistake not found");
  return m;
}

export async function setResolved(userId: string, id: string, resolved: boolean) {
  await load(userId, id);
  const db = await getDb();
  return (await db.update(mistakes, id, { resolved }))!;
}

export async function deleteMistake(userId: string, id: string) {
  await load(userId, id);
  const db = await getDb();
  await db.remove(mistakes, id);
}

/** Checks a drill answer. A correct answer marks the mistake resolved; it comes back if the same error is made again. */
export async function answerDrill(userId: string, id: string, answer: string) {
  const m = await load(userId, id);
  const r = m.drill ? checkAnswer(answer, m.drill.answer, m.drill.accept ?? []) : checkAnswer(answer, m.corrected);
  const correct = r.result === "correct";
  await recordAttempt(userId, { kind: "mistake_drill", itemRef: `mistake:${m.id}`, skill: CATEGORY_SKILL[m.category], correct, score: correct ? 1 : r.result === "accent" ? 0.7 : 0, response: answer.slice(0, 500) });
  if (correct && !m.resolved) await setResolved(userId, id, true);
  return { ...r, resolved: correct || m.resolved };
}
