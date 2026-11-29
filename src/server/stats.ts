import "server-only";
import { getDb } from "@/db";
import { attempts, mistakes, type MistakeCategory, type Skill } from "@/db/schema";

const newestFirst = (a: { createdAt: Date }, b: { createdAt: Date }) => b.createdAt.getTime() - a.createdAt.getTime();

export const SKILLS: Skill[] = ["listening", "reading", "speaking", "writing", "vocabulary", "grammar", "pronunciation"];

export type SkillStat = { skill: Skill; attempts: number; recentAccuracy: number | null; previousAccuracy: number | null };

/** Demonstrated performance per skill from scored attempts (last 30 vs the 30 before). */
export async function skillStats(userId: string): Promise<SkillStat[]> {
  const db = await getDb();
  const out: SkillStat[] = [];
  const all = await db.find(attempts, { userId });
  for (const skill of SKILLS) {
    const mine = all.filter((a) => a.skill === skill);
    const rows = mine.filter((a) => a.correct !== null || a.score !== null).sort(newestFirst).slice(0, 60);
    const val = (r: { correct: boolean | null; score: number | null }) => r.score ?? (r.correct ? 1 : 0);
    const recent = rows.slice(0, 30), prev = rows.slice(30);
    const avg = (xs: typeof rows) => (xs.length >= 3 ? xs.reduce((s, r) => s + val(r), 0) / xs.length : null);
    out.push({ skill, attempts: mine.length, recentAccuracy: avg(recent), previousAccuracy: avg(prev) });
  }
  return out;
}

export async function topMistakes(userId: string, limit = 5) {
  const db = await getDb();
  return (await db.find(mistakes, { userId, resolved: false }))
    .sort((a, b) => b.occurrences - a.occurrences || b.lastSeenAt.getTime() - a.lastSeenAt.getTime()).slice(0, limit);
}

export async function mistakeCategoryCounts(userId: string) {
  const db = await getDb();
  const by = new Map<MistakeCategory, number>();
  for (const m of await db.find(mistakes, { userId, resolved: false })) by.set(m.category, (by.get(m.category) ?? 0) + m.occurrences);
  return [...by].map(([category, n]) => ({ category, n }));
}
