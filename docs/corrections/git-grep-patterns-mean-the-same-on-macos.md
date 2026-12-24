# A pattern for `git grep -E` uses only what every system reads the same way

On Dec 23, 2026 release 3.51.4 stayed unfinished because "Contributor guide
(macos-latest)" failed three times (#2004). `scripts/test-related.mjs` searched
with `\b` for the end of a word. On Linux and Windows git brings its own pattern
engine and knows that sign. On macOS git uses the system's engine, where it
means something else: the search found 504 test files instead of 611, so anyone
working on a Mac skipped 107 of them without a word.

Write `([^[:alnum:]_]|$)` for a word end, `[[:space:]]` for a space and `[0-9]`
for a digit. `portablePattern` stands in front of every search and refuses the
other signs on every system, so a wrong pattern fails on Linux too, long before
a Mac sees it.

Enforced by:
- `portablePattern` in `scripts/test-related.mjs`
- `scripts/test-related.test.mjs`
