---
name: brain-plan
description: "Write a phased implementation plan grounded in the project's Brainmaxxing records. Use when the user asks for a brain-backed plan or explicitly invokes brain-plan."
---

# Brain plan

Use [brain](../brain/SKILL.md) to list the project's records. Read the relevant decisions and project principles, verify them against the current code, and apply the [Multi-phase plan playbook](../poteto-mode/playbooks/multi-phase-plan.md) to substantial work. Keep a small task to a short plan. If Brain is not enabled or not available, plan from the current code and state that no records were used.

State the goal, constraints with source links, ordered phases and dependencies, files each phase may change, checks and pass criteria, and open decisions. Describe an observable check for each phase. Return the plan in chat. Invoking this skill alone does not save the plan. Save it with [brain](../brain/SKILL.md) as a record of kind `plan` only after the user approves that exact plan, or asks you to save it. If Brain cannot save the plan, report the outcome and leave the plan in chat. Do not create a file for it. Do not implement the plan.
