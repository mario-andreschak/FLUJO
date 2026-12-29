# A plain script uses only names it defines or imports

TypeScript reports a missing import in `src`. Nothing did in `scripts` and
`bin`: the check of the cloud worker image lost an import, stopped at once with
a ReferenceError, and would have held back the next release, because no pull
request runs it. One script test had never been able to pass for the same reason.

The website came next: a tidied-up function of the short film used a name that was
gone, and for two days the page stopped halfway, without its timeline. So the
scripts of the website, the desktop app and the browser tests are looked at, too.

Enforced by:
- `no-undef` in `eslint.config.mjs`
- `npm run lint:all`
