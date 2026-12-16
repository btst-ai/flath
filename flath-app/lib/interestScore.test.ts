import { describe, expect, it } from "vitest";
import { interestScoreDelta } from "./interestScore";

describe("interestScoreDelta", () => {
  it.each([
    ["fav", 30],
    ["up", 5],
    ["down", -5],
    ["archive", -30],
  ] as const)("maps %s to its heat adjustment", (interaction, expected) => {
    expect(interestScoreDelta(interaction)).toBe(expected);
  });
});
