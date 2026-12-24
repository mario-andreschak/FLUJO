# A code scanning alert is called fixed or explained only after reading the exact expression the scan flags

Alert #507 in the Fleet listener was explained from its line twice: #1989
called it fixed and #1992 wrote a reason about answer header names, while every
scan flagged `answer.statusCode ?? 502` on that line, the status code passed to
`writeHead`. A written reason in `docs/security/alert-triage.json` reviewed
since 2026-12-22 gives `flagged`, the exact text at the alert's flagged columns
(`most_recent_instance.location` of the alert), and quotes it in the reason.
The live check reads that text at the scanned commit and sends the alert back
to the queue when the scan flags something else. A pull request scan shows only
alerts on the lines it changed, so it cannot prove an alert on an unchanged
line is fixed.

Enforced by:
- `scripts/security-response-check.test.mjs`
- `FLAGGED_REQUIRED_FROM` in `scripts/security-response-check.mjs`

Verified by:
- `npm run check:security-response` compares each named `flagged` text with the text the scan flags now (the nightly full check on main runs it)
