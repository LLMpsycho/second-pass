# Earlier checks

Find a kind of bug that keeps coming back, and catch it closer to where it is written.

## Sort the past bugs

Read the last 20 commits that fixed bugs in the areas you chose, with their diffs. For each, record the fault, what caught it, and the earliest place that could have. Write unknown when nothing shows what caught it. The places, earliest first:

1. a type or data shape that cannot hold the wrong value
2. a type check or lint rule
3. an input check where the data enters
4. a test
5. a CI job

Group the bugs by fault. Take a group only when it holds at least two bugs that one check could catch.

## Choose the check

Take the earliest place that catches the group with tools the project already runs. If a check was already there and missed the bugs, repair it instead of adding another. When the place is a test, follow [Test suite](test-suite.md).

## Try to disprove it

Write the check from one bug in the group, then replay it in a scratch copy:

1. For every bug in the group, run it on the commit before the fix. It must fail, and point at that fault.
2. Run it on the fix. That failure must be gone.
3. Plant each fault in today's code, on the path the data takes today. It must fail there too.
4. Run it on today's code as it is. Each report is a real bug or a false alarm.

If an old commit no longer runs, or the check does not fit it, rely on the planted fault and say so.

Hold a real bug back. If the check cannot pass while that bug is there, mark only the faulty value as a known bug in the tool's own way. Then plant a different fault on that line. If the marker hides it, hold the check back as well.

Reject the idea if the check misses a bug it was not written from, misses a planted fault, or still reports correct code once it is in place. A new type needs edits where it is used. Count those files as cost, not as false alarms.

## Measure the gain

Report past bugs caught out of the group, false alarms on today's code, files edited to fit the check, and the time it adds where it runs. Vet that time with the **benchmark-checklist** skill. Say whether a failure now blocks merges, and that a replay shows what the check would have caught, not what it will catch.

## Hold back

- Letting a new rule or CI job block a merge or a release. Add it as a warning, make it fire, and run every command that gates a merge or a release. If one fails, leave the check out and ask.
- An input check that refuses something the product accepts today.
- A constraint on data that is already stored.
- A new tool or dependency.
