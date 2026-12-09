# Once npm holds a version, the release finishes it at that commit

Releasing 3.49.1 on Dec 8, 2026, all five npm packages were out when a pull
request merged into main. The last step refused to tag because main was no
longer the release commit, and neither resuming nor starting the release again
could finish it: npm never lets a version be published twice.

npm versions cannot be replaced, so main must be the release commit only until
the first package of a version reaches npm. After that, publishing the rest,
tagging, resuming and watching need only a main that still contains the
commit. A rewritten main still stops the release.

Enforced by:
- `scripts/npm-release.test.mjs`
- `scripts/release-github.test.mjs`
- `scripts/release-arguments.test.mjs`
- `assertMainContains` in `scripts/npm-release.mjs`
