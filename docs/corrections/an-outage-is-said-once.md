# A machine that does not answer says so once, and one outage is one line of what happened

The page of a machine says why it does not answer at the top, with what to do and
"Try again"; the other parts of the page show what was known last and do not repeat it.
Under "What happened" everything between the first failure and the next answer is one
line with its end. A single call that did not get through is told to whoever made it.

Enforced by:
- `__tests__/frontend/components/Fleet/MachinesPage.test.tsx`
- `__tests__/fleet/fleetQuietActivity.test.ts`
