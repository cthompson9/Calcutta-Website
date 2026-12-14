---
name: Calcutta XIII MLB win scoring
description: Retroactive correction of League Championship and World Series win values.
---

Calcutta XIII MLB postseason games have always awarded **5 points per LCS win** and **10 points per World Series win**. The previously stored 4/8 win values were a bug, not a historical rule change. Leave sweep bonuses, Wild Card and Division Series wins, ownership, and Calcutta XII unchanged.

**Why:** The user explicitly corrected the historical scoring intent. The two mistaken win values were stored as active rules and affected the live earned-point calculation and provisional point inventory.

**How to apply:** Recalculate XIII results from the existing finalized games using the corrected rules. Derive the denominator from the current series inventory; 218 is the corrected early-playoffs reference, not a permanent hardcoded denominator. Label any retained 4/8 test data as pre-correction evidence, never as the approved rubric.
