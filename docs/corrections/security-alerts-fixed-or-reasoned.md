# Every open security alert is fixed or has a written reason that expires

Until December 2026 only its unit test ran in CI. So 15 code scanning and 24
package alerts waited without anybody noticing, until a release review looked
at them. The nightly full check on `main` now runs it, fails on every open alert
without a current reason, and says what to do.

Enforced by:
- `npm run check:security-response` (the `security-alerts` job of `.github/workflows/verify-full.yml`) reads the live alerts from GitHub
- `scripts/security-response-check.test.mjs` checks the rules and that `docs/security/alert-triage.json` gives a valid reason for every listed alert
- `MAIN_CHECK_MS` in `scripts/nightly-full-check/catch-up.mjs`: release checks stand in for the check on `main` for a week at most
