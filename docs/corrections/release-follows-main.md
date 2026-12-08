# A release follows main when a merge lands during it, instead of stopping, as long as the version, its history and its tag allow it

Release 3.49.0 had to be started three times on Dec 8, 2026: every merge into
main moved main away from the released commit, and someone had to cancel the
run and edit `.git/flujo-release.json` by hand (#1591). Asking busy sessions to
stop merging does not hold. `npm run release` now follows main to the newest
commit with the same version, and still stops on a changed version, an
existing tag, rewritten history, a run that started publishing, or more moves
than check runs fit into its watch time.

Enforced by:
- `scripts/release-github.test.mjs` (follows one move, refuses on a version change, a tag, rewritten history or a publishing run, gives up after the bound)
- `followDecision` in `scripts/release-github.mjs`
