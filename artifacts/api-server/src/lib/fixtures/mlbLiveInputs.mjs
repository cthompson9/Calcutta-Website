// Relevant fields projected verbatim from ESPN's 20261007 daily scoreboard.
// Stats, articles and athlete records are omitted; no scoring evidence is synthesized.
export const conditionalDivisionGame = {
  id: "401908005", date: "2026-10-08T02:00Z",
  season: { year: 2026, type: 3, slug: "post-season" },
  competitions: [{
    date: "2026-10-08T02:00Z", timeValid: true,
    type: { id: "15", abbreviation: "QTR" },
    notes: [{ type: "event", headline: "NLDS - Game 4 If Necessary" }],
    series: {
      type: "playoff", title: "Playoff Series", summary: "MIL leads series 2-0",
      completed: false, totalCompetitions: 5,
      competitors: [{ id: "25", wins: 0, ties: 0 }, { id: "8", wins: 2, ties: 0 }],
    },
    status: { type: { id: "1", name: "STATUS_SCHEDULED", state: "pre", completed: false } },
    competitors: [
      { homeAway: "home", score: "0", team: {
        id: "25", displayName: "San Diego Padres", shortDisplayName: "Padres", abbreviation: "SD",
      } },
      { homeAway: "away", score: "0", team: {
        id: "8", displayName: "Milwaukee Brewers", shortDisplayName: "Brewers", abbreviation: "MIL",
      } },
    ],
  }],
};

// Historical Calcutta XIII capture from before the correction. The 4/8 win
// values are regression evidence of the bug, NOT current or approved rules.
// Retain numeric-driver strings, NULL modifiers, and the saved sweep alias.
export const savedMlbRuleRows = [
  ["WC Round Win", "1.000000"], ["LDS Win", "2.000000"],
  ["LCS Win", "4.000000"], ["World Series Win", "8.000000"],
  ["WC Bye", "5.000000"], ["WC Sweep", "3.000000"],
  ["LDS Sweep", "5.000000"], ["LCS Sweep", "10.000000"], ["WS Sweep", "10.000000"],
].map(([ruleName, value]) => ({
  ruleName, value, active: true, ruleType: "points",
  multiplier: null, calculation: "points", condition: null,
}));
