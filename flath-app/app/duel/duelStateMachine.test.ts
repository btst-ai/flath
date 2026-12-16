import { describe, expect, it } from "vitest";
import type { SessionWord } from "@/lib/sessionQueue";
import type { DuelConfig } from "./duelTypes";
import { duelReducer, initialDuelState } from "./duelStateMachine";

const config: DuelConfig = {
  p1: { userId: "p1", displayName: "Player 1", flag: "🇫🇷", isGuest: false },
  p2: { userId: "p2", displayName: "Player 2", flag: "🇬🇷", isGuest: false },
  source: "smart",
  dataSource: "p1",
  packId: null,
  cardMode: "rec",
  totalCards: 1,
};

const word: SessionWord = {
  word_id: "word-1",
  is_fav: false,
  is_archived: false,
  interest_score: 0,
  avg_success_rate_prod: 50,
  avg_success_rate_rec: 50,
  words_dim: {
    id: "word-1",
    greek_text: "λέξη",
    french_text: "mot",
    part_of_speech: "Nom",
    theme: "General",
    frequency_rank: 1,
  },
  track: "rec",
};

function startDuel() {
  return duelReducer(initialDuelState(), {
    type: "START",
    config,
    queue: [word],
    now: 0,
    nowIso: new Date(0).toISOString(),
  });
}

describe("duel claim timeout", () => {
  it("automatically records No Idea for the unanswered player after ten seconds", () => {
    const claimed = duelReducer(startDuel(), {
      type: "CLAIM",
      player: "p1",
      claim: "know",
      now: 1_000,
    });

    expect(claimed.round?.claimDeadlineAt).toBe(11_000);
    const timedOut = duelReducer(claimed, {
      type: "CLAIM_TIMEOUT",
      cardIndex: 0,
      deadlineAt: 11_000,
      now: 11_000,
    });

    expect(timedOut.round?.p1Claim).toBe("know");
    expect(timedOut.round?.p2Claim).toBe("forgot");
    expect(timedOut.round?.phase).toBe("await_reveal");
    expect(timedOut.round?.winner).toBe("p1");
    expect(timedOut.round?.claimDeadlineAt).toBeNull();
  });

  it("clears the deadline when both players answer and ignores the stale timeout", () => {
    const firstClaim = duelReducer(startDuel(), {
      type: "CLAIM",
      player: "p1",
      claim: "meh",
      now: 1_000,
    });
    const bothClaimed = duelReducer(firstClaim, {
      type: "CLAIM",
      player: "p2",
      claim: "know",
      now: 2_000,
    });
    const afterStaleTimeout = duelReducer(bothClaimed, {
      type: "CLAIM_TIMEOUT",
      cardIndex: 0,
      deadlineAt: 11_000,
      now: 11_000,
    });

    expect(bothClaimed.round?.claimDeadlineAt).toBeNull();
    expect(afterStaleTimeout).toBe(bothClaimed);
    expect(afterStaleTimeout.round?.p2Claim).toBe("know");
  });

  it("ignores a timeout dispatched for a different card", () => {
    const firstClaim = duelReducer(startDuel(), {
      type: "CLAIM",
      player: "p1",
      claim: "know",
      now: 1_000,
    });
    const staleTimeout = duelReducer(firstClaim, {
      type: "CLAIM_TIMEOUT",
      cardIndex: 1,
      deadlineAt: 11_000,
      now: 11_000,
    });

    expect(staleTimeout).toBe(firstClaim);
  });

  it("uses the timeout choice if the second answer arrives after the deadline", () => {
    const firstClaim = duelReducer(startDuel(), {
      type: "CLAIM",
      player: "p1",
      claim: "know",
      now: 1_000,
    });
    const lateAnswer = duelReducer(firstClaim, {
      type: "CLAIM",
      player: "p2",
      claim: "know",
      now: 11_001,
    });

    expect(lateAnswer.round?.p2Claim).toBe("forgot");
    expect(lateAnswer.round?.phase).toBe("await_reveal");
  });
});
