export type InterestInteraction = "fav" | "up" | "down" | "archive";

export function interestScoreDelta(interaction: InterestInteraction): number {
  switch (interaction) {
    case "fav":
      return 30;
    case "up":
      return 5;
    case "down":
      return -5;
    case "archive":
      return -30;
  }
}
