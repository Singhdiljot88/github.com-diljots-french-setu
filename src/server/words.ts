import "server-only";
import { getDb } from "@/db";
import { reviewCards, reviewLogs, savedWords, type CardKind } from "@/db/schema";
import { schedule, type Rating } from "@/lib/srs";
import { endOfLocalDay, localDate, startOfLocalDay } from "@/lib/dates";
import { NEW_CARD_LIMIT, REVIEW_LIMIT, type DailyMinutes } from "@/lib/schedule";
import { HttpError } from "./http";

export type SaveWord = { fr: string; en: string; hi?: string; gender?: string | null; isPhrase?: boolean; entryId?: string | null; source: "dictionary" | "lesson" | "web" | "custom" | "mistake"; sourceRef?: string | null; personalExample?: string | null; kinds?: CardKind[] };

export function defaultKinds(w: { isPhrase?: boolean; gender?: string | null; source: string }): CardKind[] {
  if (w.isPhrase) return ["fr_to_meaning", "dictation"];
  const kinds: CardKind[] = ["fr_to_meaning", "meaning_to_fr"];
  if (w.source === "dictionary") {
    kinds.push("audio");
    if (w.gender === "m" || w.gender === "f") kinds.push("gender");
  }
  return kinds;
}

/** Saves a word or phrase for the learner and creates its review cards. Idempotent per (user, fr). */
export async function saveWord(userId: string, w: SaveWord) {
  const db = await getDb();
  const fr = w.fr.trim().replace(/\s+/g, " ");
  if (!fr || fr.length > 200) throw new HttpError(400, "Invalid word");
  const existing = await db.findOne(savedWords, { userId, fr });
  if (existing) {
    if (w.kinds?.length) await addCards(userId, existing.id, w.kinds);
    return { id: existing.id, created: false };
  }
  const inserted = await db.insert(savedWords, {
    userId, fr, en: w.en.trim().slice(0, 300), hi: (w.hi ?? "").trim().slice(0, 300), gender: w.gender ?? null, isPhrase: !!w.isPhrase,
    entryId: w.entryId ?? null, source: w.source, sourceRef: w.sourceRef ?? null, personalExample: w.personalExample ?? null,
  });
  await addCards(userId, inserted.id, w.kinds ?? defaultKinds(w));
  return { id: inserted.id, created: true };
}

export async function addCards(userId: string, savedWordId: string, kinds: CardKind[]) {
  const db = await getDb();
  if (!kinds.length) return;
  // One card per (word, kind).
  const have = new Set((await db.find(reviewCards, { userId, savedWordId })).map((c) => c.kind));
  for (const kind of new Set(kinds)) if (!have.has(kind)) await db.insert(reviewCards, { userId, savedWordId, kind });
}

type QueueOpts = { timezone: string; dailyMinutes: DailyMinutes; now?: Date };

/** Today's review queue: due cards (capped) plus new cards (capped), one card per word per session. */
export async function reviewQueue(userId: string, o: QueueOpts) {
  const db = await getDb();
  const now = o.now ?? new Date();
  const today = localDate(o.timezone, now);
  const dayEnd = endOfLocalDay(today, o.timezone);
  const dayStart = startOfLocalDay(today, o.timezone);
  const cards = await db.find(reviewCards, { userId });
  const words = new Map((await db.find(savedWords, { userId })).map((w) => [w.id, w]));
  const newToday = cards.filter((c) => c.firstReviewedAt && c.firstReviewedAt > dayStart).length;
  const newLimit = Math.max(0, NEW_CARD_LIMIT[o.dailyMinutes] - newToday);
  const reviewLimit = REVIEW_LIMIT[o.dailyMinutes];

  const withWord = (list: typeof cards) => list.flatMap((card) => { const word = card.savedWordId ? words.get(card.savedWordId) : undefined; return word ? [{ card, word }] : []; });
  const dueCards = cards.filter((c) => c.state !== "new" && c.dueAt <= dayEnd);
  const due = withWord([...dueCards].sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime()));
  const newCards = cards.filter((c) => c.state === "new");
  const fresh = newLimit > 0 ? withWord([...newCards].sort((a, b) => a.firstAddedAt.getTime() - b.firstAddedAt.getTime() || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0))).slice(0, newLimit * 3) : [];

  // Learning cards due later today are included; the client shows each one when its time comes.
  const dueNow = due;
  const seenWords = new Set<string>();
  const out: typeof due = [];
  for (const d of dueNow) { if (out.length >= reviewLimit) break; out.push(d); seenWords.add(d.word.id); }
  let added = 0;
  for (const d of fresh) {
    if (added >= newLimit) break;
    if (seenWords.has(d.word.id)) continue; // bury siblings: one new card per word per day
    out.push(d); seenWords.add(d.word.id); added++;
  }
  const total = dueCards.length;
  const newWaiting = newCards.length;
  return {
    cards: out.map(({ card, word }) => ({ card, word })),
    dueTotal: Number(total),
    overdueCapped: Number(total) > reviewLimit,
    newWaiting: Number(newWaiting),
    newLimitRemaining: newLimit,
  };
}

export async function rateCard(userId: string, cardId: string, rating: Rating, answer: string | undefined, now = new Date()) {
  const db = await getDb();
  const found = await db.get(reviewCards, cardId);
  const card = found?.userId === userId ? found : null;
  if (!card) throw new HttpError(404, "Card not found");
  const next = schedule(card, rating, now);
  await db.update(reviewCards, card.id, {
    state: next.state, ease: next.ease, intervalDays: next.intervalDays, step: next.step, reps: next.reps, lapses: next.lapses, dueAt: next.dueAt,
    lastReviewedAt: now, firstReviewedAt: card.firstReviewedAt ?? now,
  });
  await db.insert(reviewLogs, {
    userId, cardId: card.id, rating, answer: answer?.slice(0, 300) ?? null, prevState: card.state, prevDueAt: card.dueAt, prevIntervalDays: card.intervalDays,
    nextDueAt: next.dueAt, nextIntervalDays: next.intervalDays, reviewedAt: now,
  });
  return next;
}

export async function wordHistory(userId: string, wordId: string) {
  const db = await getDb();
  const found = await db.get(savedWords, wordId);
  const word = found?.userId === userId ? found : null;
  if (!word) throw new HttpError(404, "Word not found");
  const cards = await db.find(reviewCards, { savedWordId: wordId, userId });
  const ids = new Set(cards.map((c) => c.id));
  const logs = cards.length ? (await db.find(reviewLogs, { userId })).filter((l) => ids.has(l.cardId)).sort((a, b) => a.reviewedAt.getTime() - b.reviewedAt.getTime()) : [];
  return { word, cards, logs };
}

/** "Retained" = review-state cards with an interval of at least 7 days. */
export async function vocabularyStats(userId: string) {
  const db = await getDb();
  return vocabularyCounts(await db.find(savedWords, { userId }), await db.find(reviewCards, { userId }));
}

/** Pure: distinct words, words with a retained card, and words with a card still being learned. */
export function vocabularyCounts(words: { id: string }[], cards: { savedWordId: string | null; state: string; intervalDays: number }[]) {
  const ids = new Set(words.map((w) => w.id));
  const retained = new Set<string>(), learning = new Set<string>();
  for (const c of cards) {
    if (!c.savedWordId || !ids.has(c.savedWordId)) continue;
    if (c.state === "review" && c.intervalDays >= 7) retained.add(c.savedWordId);
    if (c.state === "learning" || c.state === "relearning" || (c.state === "review" && c.intervalDays < 7)) learning.add(c.savedWordId);
  }
  return { words: ids.size, retained: retained.size, learning: learning.size };
}

/** Deletes a saved word with its review cards and their review history. */
export async function deleteWord(userId: string, wordId: string) {
  const db = await getDb();
  if (!(await db.getOwned(savedWords, wordId, userId))) return;
  for (const card of await db.removeWhere(reviewCards, { userId, savedWordId: wordId })) await db.removeWhere(reviewLogs, { userId, cardId: card.id });
  await db.remove(savedWords, wordId);
}
