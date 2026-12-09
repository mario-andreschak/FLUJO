# An open `release-hold` issue stops every automatic release rerun and dispatch

Release runs now retry and continue by themselves, so cancelling a run no
longer stops a bad release: something would start it again. The stop switch
is any open GitHub issue with the `release-hold` label. Anything that reruns
or dispatches a release run reads it first through `releaseHold` and does
nothing while it is on. A switch that cannot be read never counts as lifted.

Enforced by:
- `scripts/release-hold.test.mjs`
- `releaseHold` in `scripts/release-hold.mjs`
