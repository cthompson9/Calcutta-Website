---
name: ESPN MLB scoreboard discovery
description: MLB scoreboard request boundaries and explicit postseason filtering.
---

Use validated daily ESPN MLB scoreboard requests and inspect each event's season year and season type; do not trust a request's postseason filter or infer tournament completeness from a nonempty response.

**Why:** In direct source checks, both MLB scoreboard hosts rejected date-range requests with HTTP 400. A season request with `seasontype=3` returned preseason games, whereas daily requests returned usable structured postseason evidence.

**How to apply:** Bound discovery/backfill requests, persist the covered dates, and filter events explicitly before ingestion. Preserve prior evidence when a daily response is partial or empty. Postseason round/game labels and final scores must be validated, not inferred from the calendar date or series summary.

ESPN rainout and makeup listings can append `Rain - Makeup on Oct 18` or `Makeup of Oct 16` to an otherwise explicit round/game headline. A replacement may have a different provider ID while reusing the postponed listing's game number.

**Why:** Live ALCS evidence contained a postponed Game 4 and a different, active Game 4. Rejecting the suffix blocked the entire refresh; treating both as contests incorrectly blocked scoring.

**How to apply:** Preserve both provider observations as evidence. Only exclude an explicitly postponed listing from contest uniqueness and calendar assignment when exactly one non-postponed replacement has the same series, game number and participants. Never suppress duplicate played games or infer final scores from the series summary.
