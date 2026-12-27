# Test suite

## Ask what the suite has caught

Read failed CI runs and the commits that fixed them. Sort each failure by what the fix changed:

- Product code: the suite caught a fault.
- Only the test: the test was wrong, tied to internals, or flaky.
- Nothing, and a rerun passed: the test, the product, or the CI machine is flaky.

Read the commits that fixed bugs as well. A bug that reached users with a green suite shows where a test is missing.

## Plant faults

Work in a scratch copy, never in the user's checkout. Pick behaviour that matters in the areas you chose. Plant one fault at a time, such as a wrong value, a skipped write, or a missing permission check. Run the tests and record which ones fail. Confirm that the faulty line ran before you say that the tests missed it. Undo each fault before you plant the next.

## Look for

- tests that cannot fail
- tests tied to internals
- tests that repeat another test
- flaky tests
- slow tests

Judge the first two with the two edits in [Test Behavior, Not Implementation](../../principle-test-behavior-not-implementation/SKILL.md).

## Act on what you found

- **Delete** a test only after you show that another test fails for the same planted fault. If no other test does, rewrite it to catch the fault.
- **Add** a test where a planted fault went unnoticed and the behaviour matters. Show that it fails with the fault and passes without it.
- **Flaky.** Find the cause before you change the test. If the product causes it, that is a bug, so hold it back.
- **Slow.** Find what the time is spent on. After the change, plant the same faults and confirm that the test still catches them.

The pin for a change to the tests is the list of planted faults and the tests that caught each one.

## Measure the gain

Report planted faults caught, before and after, out of the same list. For a slow or flaky test, also report the suite time or the failures over a stated number of runs. Vet times with the **benchmark-checklist** skill.

## Hold back

- Dropping a check that the team requires before a merge or a release.
