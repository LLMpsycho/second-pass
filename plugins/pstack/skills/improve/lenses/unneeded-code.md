# Unneeded code

Stay inside the areas you chose in step 1 of [Improve](../SKILL.md).

## Look for

- code that nothing reaches
- settings that nobody sets
- wrappers with one caller
- dependencies that one standard call replaces
- two copies of one rule

## Try to disprove it

A text search with no hits is not proof. Check each way the code could still be used:

- lookups by name, such as a registry, reflection, or a name built from strings
- exports used outside the repository
- templates and config files
- scheduled jobs
- feature flags, including the state that is off today

Then run the check that fits the idea:

- **Unreached code.** Remove it in a scratch copy. Build, run the tests that cover the code around it, and start the product.
- **A setting.** Check whether any deployed environment sets it, not only the repository. If you cannot see that, hold the item back and ask.
- **A wrapper.** Read what it adds. Keep it if it guards an outside service, handles errors, or lets tests replace something slow.
- **A dependency.** Run the dependency and the standard call on the same inputs, including empty, very large, and malformed ones. Compare the outputs.
- **Two copies of a rule.** Run both on the same inputs. If they disagree, do not merge them. Hold the item back and ask which one is right.

## Measure the gain

Success is less for a reader to hold, not lines removed. Name one question a reader has about this code. Count the files and layers they open to answer it, before and after. Use the test in [Minimize Reader Load](../../principle-minimize-reader-load/SKILL.md). If the count does not drop, revert.

## Hold back

- Removing anything a user can see, including a command, an option, an endpoint, or a message.
- Removing an export when you cannot tell who uses it.
