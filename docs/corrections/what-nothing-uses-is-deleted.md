# Code that nothing uses is deleted in the change that stops using it

A page or function that is replaced leaves helpers, types, texts and packages
behind. A journey even kept passing because it read its words from a dialog no
page showed any more. `npm run check:unused` finds files, exports, saved settings and packages
that nothing loads, files that only their own tests load, and texts of the
catalogs that nothing shows, and scripts that no command, workflow, guide or
other script leads to. What is loaded by its name or path stands in `knip.jsonc`
with the reason, and the check fails for an entry that is no longer needed, so
that list only shrinks.

Functions that only a test uses are not found, because a test counts as a user.
Delete such a function together with its test when you come across one.

Enforced by:
- `npm run check:unused`
