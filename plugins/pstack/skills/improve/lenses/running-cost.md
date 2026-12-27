# Running cost

## Count units per user action

Pick one frequent user action. Run it on a local or test copy and count, for one action:

- database trips
- bytes moved
- log lines written
- paid calls to outside services

Take the counts from a run, such as a query log, a network trace, or the log output. Do not take them from reading the code. Replace paid calls with a local stand-in that counts them.

Then look for cost that no action causes:

- Storage that only grows. Find what deletes old rows, files, and logs. If nothing does, work out the growth per action or per day.
- Work that runs when nobody is using the product. Start it, leave it idle, and count the same units.

## Try to disprove it

- Multiply the units by how often the action happens. If the total is small next to the rest of the bill or usage export, reject the idea.
- Find who reads the output. A log line, a stored copy, or a scheduled job may serve an alert, an audit, or a legal rule. If you cannot tell, hold the item back and ask.
- For a repeated call, check that the answer cannot change between the calls.

## Measure the gain

Report units per action before and after, for the same action on the same data. For idle work, report units per hour.

Give money only from a bill or a price the user supplied, and show the arithmetic. Otherwise give units and no money.

If the change also claims to save time, vet that number with the **benchmark-checklist** skill.

## Hold back

- Saving money by making users wait longer.
- Saving money by losing data, including shorter retention and fewer backups.
- Changing a plan, a provider, or a service limit.
