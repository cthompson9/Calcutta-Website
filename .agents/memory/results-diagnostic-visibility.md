---
name: Results diagnostic visibility
description: Admin-only stale-data and partial-coverage banners on MLB Results.
---

Show the “Stale Data” and “Partial Coverage” banners only when admin mode is activated. Hide them for non-admins and immediately after admin mode is locked.

**Why:** The user explicitly requested admin-only visibility for these two banners.

**How to apply:** Use the existing validated admin-mode state. This is a presentation rule, not permission to weaken coverage requirements, replace unknown financial values with zeros, or treat stale observations as current. Keep genuine results-unavailable messages visible.
