# User waiting

Start from one real user action and follow it from the input to the finished result on screen or in the output.

## Measure the action first

Run the action on a local or test copy. Record the total time, then count:

- trips to the database
- trips over the network
- bytes sent
- waits that run one after another when neither needs the other's result

Repeat at 10 and at 100 times the real data size. Take the real size from the user or from data you already have. If neither gives it, state the size you assumed.

## Check the edge cases

Run the same action again:

- with no data, then with the most data the user expects to hold
- over a throttled connection
- twice at the same moment
- straight after an edit, while a cache may still hold the old value

A wrong result here is a bug. Hold it back as step 3 of [Improve](../SKILL.md) says.

## Try to disprove it

- Work out the share of the total time the slow part takes. If removing all of it would not change what the user notices, reject the idea.
- If the action is slow only at a size no user will reach, reject the idea and record the size.
- Before you run two waits together, check that the second does not use the first's result, its lock, or its error.

## Order the fixes

Try fixes in the order of the performance mantras in step 2 of [Perf issue](../../poteto-mode/playbooks/perf-issue.md). Borrow only the order, not that step's stop rule.

## Measure the gain

Measure the whole action, not only the part you changed. Vet every number with the **benchmark-checklist** skill before you rank by it or report it.

## Hold back

- Showing older data, less data, or a result before it is saved.
- Moving work to the background when the user could then miss a failure.
