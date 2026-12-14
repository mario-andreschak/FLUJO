# A release that failed or stalled is finished or flagged by the supervisor, not by a person

Releases 3.48.5, 3.48.8 and 3.49.0 failed once and were never touched
again, and the release evidence was red on six releases in a row with no
issue. A person had to notice, rerun, resume or start the follow-up runs. The
release supervisor now works out each version's next step from GitHub's own
state whenever a release workflow ends and while a release is in flight, reruns a run once when it failed on a passing
glitch, and otherwise opens one assigned issue that says what is red (#1823).

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `planVersion` in `scripts/release-supervisor.mjs`
