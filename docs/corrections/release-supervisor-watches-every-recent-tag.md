# The release supervisor keeps watching an older tag that is not finished yet

The supervisor only looked after the newest tag. Once the next version was
tagged, an older one still waiting for its image, installer or full checks
was dropped: its reruns, its 6-hour report and its flaky note never happened
(#1684). With releases a few hours apart, that was most of them.

- The newest tag is watched for three days, every older tag for a day after
  its release run passed (`OLDER_TAG_MS`). A version still unfinished after 6 hours has an open
  issue, and that keeps it watched until it is done.
- Once the tag stands on a run that passed, the failed runs before it are not
  read again, so watching more tags costs few GitHub calls. A version or tag
  that dropped out of the newest runs GitHub lists is read by its own commit.

Enforced by:
- `scripts/release-supervisor.test.mjs`
- `readReleaseFacts` in `scripts/release-supervisor.mjs`
