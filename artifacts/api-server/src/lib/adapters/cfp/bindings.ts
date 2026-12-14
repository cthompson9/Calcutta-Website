import { CFP_2026 } from "./config";
import { ESPN_CFB_SCOREBOARD } from "./provider";

// ESPN's 2026 postseason scoreboard, matched to CFP bowl identity, seed and kickoff.
// January fixtures belong to the 2026 season. TBD is never a team identity.
export const espnTeams: Readonly<Record<string, string>> = {
  "61": "Georgia",
  "254": "Utah",
  "87": "Notre Dame",
  "154": "Wake Forest",
  "251": "Texas",
  "2633": "Tennessee",
  "2390": "Miami",
  "252": "BYU",
  "84": "Indiana",
  "2641": "Texas Tech",
  "2294": "Iowa",
  "68": "Boise State",
};
export const espnSlots: Readonly<Record<string, string>> = {
  "r1-89": "401874295",
  "r1-512": "401874297",
  "r1-611": "401874296",
  "r1-710": "401874298",
  "qf-1": "401874342",
  "qf-4": "401874321",
  "qf-3": "401874320",
  "qf-2": "401874299",
  "sf-1": "401874300",
  "sf-2": "401874301",
  final: "401874322",
};
export const scoreboardDates = [
  ...new Set(
    CFP_2026.slots.map((slot) =>
      slot.kickoffAt!.slice(0, 10).replaceAll("-", ""),
    ),
  ),
];
export const scoreboardUrl = (date: string) =>
  ESPN_CFB_SCOREBOARD + "?dates=" + date;
