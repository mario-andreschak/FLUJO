# A plain script uses only names it defines or imports

TypeScript reports a missing import in `src`. Nothing did in `scripts` and
`bin`: the check of the cloud worker image lost an import, stopped at once with
a ReferenceError, and would have held back the next release, because no pull
request runs it. One script test had never been able to pass for the same reason.

Enforced by:
- `no-undef` in `eslint.config.mjs`
- `npm run lint:all`
