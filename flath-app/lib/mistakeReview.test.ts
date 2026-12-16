import { describe, expect, it } from "vitest";
import {
  filterSuccessfulWords,
  filterWordsReviewedInLast24Hours,
  getMistakeReviewSet,
  sampleMistakeReviewWords,
} from "./mistakeReview";
import type { UserSetting } from "./sessionQueue";

const NOW = new Date("2026-12-16T12:00:00Z").getTime();

function makeWord(
  word_id: string,
  greek_text: string,
  last_mistake_at: string,
  overrides: Partial<UserSetting> = {},
): UserSetting {
  return {
    word_id,
    is_fav: false,
    is_archived: false,
    interest_score: 0,
    avg_success_rate_prod: 100,
    avg_success_rate_rec: 100,
    last_reviewed: null,
    last_mistake_at,
    mistake_count: 1,
    words_dim: {
      id: word_id,
      greek_text,
      french_text: "",
      part_of_speech: "",
      theme: "",
      frequency_rank: 1,
    },
    ...overrides,
  };
}

describe("mistake review sets", () => {
  it("keeps recent mistakes in Recent and splits older words 25/75 by date", () => {
    const words = [
      makeWord("recent", "νέο", "2026-12-15T12:00:00Z"),
      makeWord("old-a", "alpha", "2026-10-01T12:00:00Z"),
      makeWord("old-b", "beta", "2026-10-01T12:00:00Z"),
      makeWord("old-c", "gamma", "2026-09-01T12:00:00Z"),
      makeWord("old-d", "delta", "2026-08-01T12:00:00Z"),
    ];

    expect(getMistakeReviewSet(words, "recent", NOW).map((word) => word.word_id))
      .toEqual(["recent"]);
    expect(getMistakeReviewSet(words, "medium", NOW).map((word) => word.word_id))
      .toEqual(["old-a"]);
    expect(getMistakeReviewSet(words, "old", NOW).map((word) => word.word_id))
      .toEqual(["old-b", "old-c", "old-d"]);
  });

  it("moves a word back to Recent when its latest mistake becomes recent", () => {
    const word = makeWord("w1", "λέξη", "2026-10-01T12:00:00Z");
    const recentlyMistaken = {
      ...word,
      last_mistake_at: "2026-12-15T12:00:00Z",
    };

    expect(getMistakeReviewSet([word], "medium", NOW)).toHaveLength(1);
    expect(getMistakeReviewSet([recentlyMistaken], "recent", NOW)).toHaveLength(1);
  });

  it("uses the all-time average of production and recognition for the success filter", () => {
    const words = [
      makeWord("at-threshold", "alpha", "2026-10-01T12:00:00Z", {
        avg_success_rate_prod: 80,
        avg_success_rate_rec: 70,
      }),
      makeWord("above-threshold", "beta", "2026-10-01T12:00:00Z", {
        avg_success_rate_prod: 90,
        avg_success_rate_rec: 70,
      }),
    ];

    expect(filterSuccessfulWords(words).map((word) => word.word_id)).toEqual(["at-threshold"]);
  });

  it("excludes words reviewed within the rolling 24-hour window", () => {
    const words = [
      makeWord("recently-reviewed", "alpha", "2026-10-01T12:00:00Z", {
        last_reviewed: new Date(NOW - 12 * 60 * 60 * 1000).toISOString(),
      }),
      makeWord("older-review", "beta", "2026-10-01T12:00:00Z", {
        last_reviewed: new Date(NOW - 25 * 60 * 60 * 1000).toISOString(),
      }),
    ];

    expect(filterWordsReviewedInLast24Hours(words, NOW).map((word) => word.word_id))
      .toEqual(["older-review"]);
  });

  it("samples without replacement and gives heat twice the factor weight", () => {
    const lowHeat = makeWord("low", "alpha", "2026-10-01T12:00:00Z");
    const highHeat = makeWord("high", "beta", "2026-10-01T12:00:00Z", {
      interest_score: 10,
    });

    const weightedPick = sampleMistakeReviewWords([lowHeat, highHeat], 1, () => 0.4);
    expect(weightedPick.map((word) => word.word_id)).toEqual(["high"]);

    const midHeat = makeWord("mid", "gamma", "2026-10-01T12:00:00Z", {
      interest_score: 5,
    });
    const selected = sampleMistakeReviewWords([lowHeat, midHeat, highHeat], 2, () => 0.4);
    expect(selected).toHaveLength(2);
    expect(new Set(selected.map((word) => word.word_id)).size).toBe(2);
  });
});
