import type { UserSetting } from "./sessionQueue";

export type MistakeReviewSet = "recent" | "medium" | "old";

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export function isMistakeReviewSet(value: string | null): value is MistakeReviewSet {
  return value === "recent" || value === "medium" || value === "old";
}

export function filterSuccessfulWords(words: UserSetting[]): UserSetting[] {
  return words.filter((word) => {
    const prod = Number.isFinite(word.avg_success_rate_prod) ? word.avg_success_rate_prod : 50;
    const rec = Number.isFinite(word.avg_success_rate_rec) ? word.avg_success_rate_rec : 50;
    return (prod + rec) / 2 <= 75;
  });
}

export function filterWordsReviewedInLast24Hours(
  words: UserSetting[],
  now = Date.now(),
): UserSetting[] {
  const cutoff = now - 24 * 60 * 60 * 1000;
  return words.filter((word) => {
    if (!word.last_reviewed) return true;
    return new Date(word.last_reviewed).getTime() < cutoff;
  });
}

function compareByLatestMistake(a: UserSetting, b: UserSetting): number {
  const dateDifference =
    new Date(b.last_mistake_at!).getTime() - new Date(a.last_mistake_at!).getTime();
  if (dateDifference !== 0) return dateDifference;
  return a.words_dim.greek_text.localeCompare(b.words_dim.greek_text, "el");
}

export function getMistakeReviewSet(
  words: UserSetting[],
  reviewSet: MistakeReviewSet,
  now = Date.now(),
): UserSetting[] {
  const cutoff = now - RECENT_WINDOW_MS;
  const withMistakes = words.filter((word) => word.last_mistake_at != null);
  const recent = withMistakes
    .filter((word) => new Date(word.last_mistake_at!).getTime() >= cutoff)
    .sort(compareByLatestMistake);

  if (reviewSet === "recent") return recent;

  const older = withMistakes
    .filter((word) => new Date(word.last_mistake_at!).getTime() < cutoff)
    .sort(compareByLatestMistake);
  const mediumCount = Math.ceil(older.length * 0.25);
  return reviewSet === "medium"
    ? older.slice(0, mediumCount)
    : older.slice(mediumCount);
}

function normalizeMinMax(values: number[]): number[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return values.map(() => 0);
  return values.map((value) => (value - min) / (max - min));
}

export function sampleMistakeReviewWords(
  words: UserSetting[],
  limit: number,
  random: () => number = Math.random,
): UserSetting[] {
  if (words.length <= limit) return [...words];
  if (limit <= 0) return [];

  const logFrequency = words.map((word) => {
    const rank = word.words_dim.frequency_rank > 0
      ? word.words_dim.frequency_rank
      : Number.MAX_SAFE_INTEGER;
    return -Math.log(rank);
  });
  const logMistakes = words.map((word) => Math.log1p(Math.max(0, word.mistake_count ?? 0)));
  const minHeat = Math.min(...words.map((word) => word.interest_score));
  const logHeat = words.map((word) => Math.log(word.interest_score - minHeat + 1));
  const normalizedFrequency = normalizeMinMax(logFrequency);
  const normalizedMistakes = normalizeMinMax(logMistakes);
  const normalizedHeat = normalizeMinMax(logHeat);
  const successWeakness = words.map((word) => {
    const prod = Number.isFinite(word.avg_success_rate_prod)
      ? word.avg_success_rate_prod
      : 50;
    const rec = Number.isFinite(word.avg_success_rate_rec)
      ? word.avg_success_rate_rec
      : 50;
    return 1 - Math.max(0, Math.min(100, (prod + rec) / 2)) / 100;
  });

  const remaining = words.map((word, index) => ({
    word,
    weight:
      1 +
      normalizedFrequency[index] +
      normalizedMistakes[index] +
      successWeakness[index] +
      2 * normalizedHeat[index],
  }));
  const selected: UserSetting[] = [];

  while (selected.length < limit && remaining.length > 0) {
    const totalWeight = remaining.reduce((total, item) => total + item.weight, 0);
    let draw = Math.max(0, Math.min(0.999999999999, random())) * totalWeight;
    let selectedIndex = remaining.length - 1;
    for (let index = 0; index < remaining.length; index++) {
      draw -= remaining[index].weight;
      if (draw < 0) {
        selectedIndex = index;
        break;
      }
    }
    selected.push(remaining[selectedIndex].word);
    remaining.splice(selectedIndex, 1);
  }

  return selected;
}
