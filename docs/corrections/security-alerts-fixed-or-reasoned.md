# Every open security alert is fixed or has a written reason that expires

Until December 2026 only its unit test ran in CI. So 15 code scanning and 24
package alerts waited without anybody noticing, until a release review looked
at them. The nightly full check on `main` now runs it, fails on every open alert
without a current reason, and says what to do. The scan of a pull request may
still run, or be red, when the pull request is merged, and an alert never holds
a release back. So the release says it when the check that proves it did not get
through its look at the alerts, or has not finished it.

Enforced by:
- `npm run check:security-response` (the `security-alerts` job of `.github/workflows/verify-full.yml`) reads the live alerts from GitHub
- `scripts/security-response-check.test.mjs` checks the rules and that `docs/security/alert-triage.json` gives a valid reason for every listed alert
- `scripts/release-readiness.test.mjs` checks that a release says so
- `MAIN_CHECK_MS` in `scripts/nightly-full-check/catch-up.mjs`: release checks stand in for the check on `main` for a week at most
