---
name: brain-plan
description: "Write a phased implementation plan grounded in the project's Brainmaxxing vault. Use when the user asks for a vault-backed plan or explicitly invokes brain-plan."
---

# Brain plan

Use [brain](../brain/SKILL.md) to locate the vault. Read the relevant decisions and project principles, verify them against the current code, and apply the [Multi-phase plan playbook](../poteto-mode/playbooks/multi-phase-plan.md) to substantial work. Keep a small task to a short plan.

Record the goal, constraints with source links, ordered phases and dependencies, files each phase may change, checks and pass criteria, and open decisions. Describe an observable check for each phase. Save under `brain/plans/` when the user invokes this skill or asks to write a vault plan. Refresh and check the index after writing. If the vault is disabled or the user asks for a plan only in chat, return the plan without creating files. Do not implement the plan.
