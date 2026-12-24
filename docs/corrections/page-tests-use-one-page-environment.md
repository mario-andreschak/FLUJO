# Page tests use the repository's page environment

`jest.environment.jsdom.cjs` makes the queries of large pages about three times
as fast, but only when it is what loads jsdom first in a Jest worker. A test
that says `@jest-environment jsdom` loads the plain one, and every later page
test of that worker is slow. Which test came first was chance: the Fleet page's
tests took 39 s in one run and 135 s in the next.

Tests in the folders of `JSDOM_TEST_GLOBS` (`jest.testMatch.mjs`) need no line
at all. A test elsewhere that needs a page starts with
`/** @jest-environment ./jest.environment.jsdom.cjs */`.

Enforced by:
- `__tests__/meta/parseAllTestFiles.test.ts`
