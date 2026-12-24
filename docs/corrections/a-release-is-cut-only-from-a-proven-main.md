# A release is cut only from a main its checks proved

The version was raised whatever state main was in, and the full check ran only
afterwards, on the tag. When it was red, the broken version was already on npm
and could not be repaired: a tag always runs its own code. In December 2026 this
is how most releases that needed a person began.

`npm run release` now asks `scripts/release-readiness.mjs` before it raises the
version. Main's check must have passed, and a full check must have passed on
main's newest commit or on a commit checked less than a day ago. A real failure
stops the release and is named. A missing full check is started, and its last job
starts the release cadence again, so the waiting release goes on without a
person. A look after a full check never starts another one, so a red main cannot
keep full checks going.

Enforced by:
- `scripts/release-readiness.test.mjs`
- `scripts/release-arguments.test.mjs`
- `proveMain` in `scripts/release-readiness.mjs`
