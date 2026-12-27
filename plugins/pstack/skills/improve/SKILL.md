---
name: improve
description: "Find what is worth changing in a codebase that already works, when nobody has named a problem. Picks where to look from evidence, tries to disprove each idea, and keeps only the changes it can prove. Use for /improve, 'what should we improve', 'how do we catch bugs earlier', or 'find what is worth fixing in this codebase'."
---

# Improve

## Pick the mode

- **Report only.** The user asks what could be better, or does not say whether to make changes. Do steps 1 to 4, then step 7. Change no project file. Keep the log and any scratch copy outside the checkout.
- **One round.** The user asks for improvements to be made. Do steps 1 to 7 once, then stop.
- **More rounds.** The user asks for more rounds and gives a stopping point. Run the **figure-it-out** skill and make each of its units one round of this skill. Read the log before each round so you do not retry a rejected idea. Without a stopping point, do one round and ask for one in the report.

## When the problem is already known

These workflows change code. When the user asked for changes to something they named, use the one that owns it instead of this skill:

- One known slow thing: [Perf issue](../poteto-mode/playbooks/perf-issue.md).
- One metric to push: [Hillclimb](../poteto-mode/playbooks/hillclimb.md).
- A known reshape: [Refactoring](../poteto-mode/playbooks/refactoring.md).
- A bug: [Bug fix](../poteto-mode/playbooks/bug-fix.md).
- A branch's own diff: the **deslop** skill.

In report only mode, stay here and look only at what the user named.

## Safety

These hold in every mode and for every subagent you start.

- Leave the user's uncommitted changes alone. If the tree is not clean, work in a separate worktree and report that those changes were not looked at.
- Install only what the project's lockfile already names.
- Never run load, faults, or writes against production systems or data.
- Do not read the user's chat history or other projects.
- Never push, open a pull request, or remove a feature unless the user asked for it.

## Steps

Put the steps for your mode in the task list.

### 1. Choose where to look

Gather evidence before you open a lens. Useful evidence:

- what users do most
- large files that change often
- commits that fixed bugs
- failed CI runs
- slow tests
- a bill or usage export the user provides

If nothing shows what users do most, take the main action from the README or the entry points and label it a guess.

List at most three areas, each with its evidence. List the areas you left out as well. Do not scan the whole codebase.

### 2. Open the lenses the evidence points to

One is fine. Do not open a lens that no evidence points to.

- [Unneeded code](lenses/unneeded-code.md): large or often-changed files, or bugs fixed in one copy of a rule and missed in another.
- [User waiting](lenses/user-waiting.md): a frequent user action that is slow or handles growing data.
- [Running cost](lenses/running-cost.md): a bill, a usage export, growing storage, or background work.
- [Test suite](lenses/test-suite.md): failed CI runs, slow or flaky tests, or bugs the tests missed.
- [Earlier checks](lenses/earlier-checks.md): the same kind of bug fixed more than once, or bugs that review or users caught first.

### 3. Try to disprove each idea

Before you change code, write down three things for each idea:

- the place, as `file:line`
- the expected gain, in words a user of the product or a reader of the code would recognise
- the one check most likely to show the idea is wrong

Run that check. An idea that survives is a finding. Reject an idea that fails, and record the reason. If you could not run the check, the idea is not a finding. Report it as unproven.

Log each result with the **show-me-your-work** skill. For a single round, use only its format and its two helpers, not its transcript audit or its trail review.

A bug you find on the way is a held back item. Report it with its reproduction and do not fix it in this round.

### 4. Rank and take few

Weigh gain, confidence, risk, and effort. Take at most three findings. When two are close, take the one that is easier to undo.

If no finding is worth its risk, change nothing and say so. That is a valid result.

### 5. Change one thing at a time

For each finding, in rank order:

1. Pin current behaviour with step 1 of [Refactoring](../poteto-mode/playbooks/refactoring.md). Take only that step, not the playbook's stop rule or its pull request.
2. Record the before value.
3. Make the smallest change that gets the gain.
4. Run the pin, then measure again with the same command, data, and machine.
5. Keep the change if the pin passes and the gain is there. Otherwise revert all of it. Log the row either way.

Make one commit per kept change if the user's request or rules allow commits. The user's rules win over this skill.

Without that permission, use a separate worktree, do not commit, and deliver patches. Do not apply them to the user's checkout. After each kept change, mark new files with `git add -N`, save `git diff --binary` as a numbered patch outside the worktree, then stage the change. The next patch then holds only the next change. Revert a failed change to the staged state, not to the last commit, or you lose the changes you kept. If the review makes you revert or fix a change, build the patches again: in a clean copy of the starting commit, make each kept change in order and save it before the next. Before you report, apply all the patches in order to another clean copy and check that its files match the worktree the reviewer passed. Ask once, in the report, whether to commit them.

After the last change, run the project's own checks on what you changed, and the tests that cover it, with every kept change in place.

### 6. Get one independent review

Give the kept changes to one subagent that did not write them. Use a model from another family when one is available, otherwise your configured model for judgment and prose from poteto-mode's [Models](../poteto-mode/SKILL.md#models) section. Start its brief with the kickoff line from poteto-mode's [Non-negotiables](../poteto-mode/SKILL.md#non-negotiables).

Give it each claim, its diff, and its check. Tell it to work in its own copy, try to break each change, and report only what a run proves.

Run the **interrogate** skill instead when a change is hard to undo or touches stored data, security, payments, or a public interface.

When a run breaks a change, revert it and check the remaining ones again without it. You may fix it once instead, if the same reviewer then tries to break the fixed change. If no independent reviewer can run, report the changes as unreviewed. Your own reading does not count.

### 7. Report

- **Kept.** Each change with its before value, after value, and commit or patch. In report only mode, list the findings here in rank order, with the evidence and expected gain for each, and say that nothing was changed.
- **Rejected.** Each idea with the check that killed it. Include changes you reverted and ideas left unproven.
- **Held back.** Each item with the one decision you need from the user.
- **Not looked at.** The areas and lenses you skipped.

**Reply:** the four lists above in that order, who reviewed the changes or that nobody did, and the log path.
