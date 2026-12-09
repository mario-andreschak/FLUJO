# A merge into main during a release never stops or restarts it

Release 3.49.0 had to be started three times on Dec 8, 2026: every merge into
main moved main away from the released commit, and someone had to cancel the
run and edit `.git/flujo-release.json` by hand (#1591). The command then
learned to cancel the run and follow main, which cost a full check run on every
merge. Now the run releases the commit it started with as long as main still
contains it (#1660), and the watch only shows progress: it never cancels a run
or follows main. Only while a run is starting does the command move it to
main's new head, because GitHub starts a run at main's newest commit (#1616).

Enforced by:
- `scripts/release-github.test.mjs` (a merge while the run waits never cancels it; a move while the run starts is followed within followDecision's rules)
- `followDecision` in `scripts/release-github.mjs`
