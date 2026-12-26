# A new line on the page costs only itself

One rule with `* + *` makes the browser look at the style of the whole list again for every line that comes, also in
lists the rule is not meant for. The rule for the files of an answer did that to the steps of a chat: with 130 of
them the browser looked at 1,335 elements for 30 new steps instead of 397. Say what comes first: `li + li`,
`.card > :where(:not(:first-child))`.

Enforced by: `__tests__/frontend/selectorsAreUnderstood.test.ts`
