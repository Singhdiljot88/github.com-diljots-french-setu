import { docId, type DB } from "@/db";
import { contentVersions, dictEntries, lessons } from "@/db/schema";
import { CURRICULUM_VERSION, DICTIONARY_SOURCE, DICTIONARY_VERSION, loadDaysFromDisk, loadDictionaryFromDisk, sha } from "@/content/load";

/**
 * Seeds versioned curriculum and dictionary content. Idempotent: content is only
 * rewritten when its hash changes, and every change is logged in content_versions.
 */
export async function seedContent(db: DB) {
  const days = loadDaysFromDisk();
  const curriculumHash = sha(days.map((d) => d.hash).join(""));
  const cvId = `curriculum-${CURRICULUM_VERSION}@${curriculumHash.slice(0, 12)}`;
  // The version log alone is not proof the content is present (a copied
  // content_versions history can arrive before the content), so also check one row.
  const firstDay = days[0]?.day.day;
  const curriculumPresent = firstDay !== undefined
    && !!(await db.get(contentVersions, cvId))
    && !!(await db.get(lessons, docId(lessons, { curriculumVersion: CURRICULUM_VERSION, day: firstDay })));
  if (days.length > 0 && !curriculumPresent) {
    // Only changed lessons are written, keeping each lesson's review status.
    const stored = new Map((await db.find(lessons, { curriculumVersion: CURRICULUM_VERSION })).map((r) => [r.day, r]));
    const changed = days.filter(({ day, hash }) => stored.get(day.day)?.contentHash !== hash);
    await db.bulkUpsert(lessons, changed.map(({ day, hash }) => ({
      curriculumVersion: CURRICULUM_VERSION, day: day.day, title: day.title.en, content: day, contentHash: hash,
      reviewStatus: stored.get(day.day)?.reviewStatus ?? "draft_ai", updatedAt: new Date(),
    })));
    await db.insertIfAbsent(contentVersions, { id: cvId, kind: "curriculum", hash: curriculumHash, notes: `${days.length} lessons` });
  }

  const dict = loadDictionaryFromDisk();
  const dvId = `dictionary-${DICTIONARY_VERSION}@${dict.hash.slice(0, 12)}`;
  const firstEntry = dict.entries[0]?.id;
  const dictionaryPresent = firstEntry !== undefined
    && !!(await db.get(contentVersions, dvId))
    && !!(await db.get(dictEntries, firstEntry));
  if (dict.entries.length > 0 && !dictionaryPresent) {
    const stored = new Map((await db.find(dictEntries, {})).map((r) => [r.id, r]));
    const changed = dict.entries.filter(({ id, entry }) => {
      const s = stored.get(id);
      return !s || s.version !== DICTIONARY_VERSION || s.source !== DICTIONARY_SOURCE || JSON.stringify(s.data) !== JSON.stringify(entry);
    });
    await db.bulkUpsert(dictEntries, changed.map(({ id, entry }) => ({
      id, version: DICTIONARY_VERSION, lemma: entry.lemma, pos: entry.pos, data: entry, source: DICTIONARY_SOURCE, reviewStatus: stored.get(id)?.reviewStatus ?? "draft_ai",
    })));
    await db.insertIfAbsent(contentVersions, { id: dvId, kind: "dictionary", hash: dict.hash, notes: `${dict.entries.length} entries` });
  }
}
