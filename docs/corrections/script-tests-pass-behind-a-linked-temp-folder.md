# A script test passes when the temp folder is behind a link, as it is on every Mac

On a Mac `os.tmpdir()` starts with `/var`, which is a link to `/private/var`. On December 25, 2026, 23 script tests failed
only there: code that refuses a path through a link got one from its own test. Only the full check has a Mac.

A test that hands a temp folder to such code makes it in the real place: `fs.realpathSync(os.tmpdir())`. The code itself
stays strict. `npm run test:checks` puts the temp folder of all script tests behind a link on Linux too, so a pull request
shows it.

Enforced by:
- `scripts/temp-behind-a-link.test.mjs`
- `npm run test:checks`
