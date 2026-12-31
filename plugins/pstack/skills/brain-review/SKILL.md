---
name: brain-review
description: "Review a diff or plan against the project's Brainmaxxing records and current code. Use when asked for a brain-backed review or explicitly invoking brain-review."
---

# Brain review

Confirm the diff or plan and its intended behavior. Use [brain](../brain/SKILL.md) to list the project's records. Read only relevant project decisions or principles, verify them against authoritative sources, and call out stale records separately. If Brain is not enabled or not available, review against the project's current documented constraints and state that no records were used.

Check scope and tradeoffs, architecture, correctness, tests, and performance where the change affects them. For each actionable finding give severity, file and line or plan section, user impact, evidence, and the smallest useful change. For a real behavior claim, run a permitted check where practical. Label unverified risks. Use [thermo-nuclear-review](../thermo-nuclear-review/SKILL.md) when the user asks for a full branch audit. Do not edit code, plan, or skills, and do not save or correct a record, as part of review.
