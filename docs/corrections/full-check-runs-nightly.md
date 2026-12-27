# The full check runs every night on main, not only at the release tag

The first-use journey, the scripted pilot and the other browser journeys run only in
`verify-full.yml`. Until #1640 that ran only on a release tag, so a wording change on a screen
(the Test model window, the view of what the AI gets, "Who changed this agent") broke the release hours
after it was merged, and the later stages went unchecked for two releases. It now also runs every
night on main, and `nightly-full-check-report.yml` keeps one issue labelled `nightly-full-check`
open until a nightly run passes again.

When you change text a journey waits for, update the journey in the same pull request
(`scripts/first-journey/`, `scripts/scripted-pilot/`, `scripts/multi-user-journey/`,
`docs/feature-map/steps/`).

Enforced by:
- `scripts/nightly-full-check/report.test.mjs`
- `scripts/nightly-full-check/report.mjs`
