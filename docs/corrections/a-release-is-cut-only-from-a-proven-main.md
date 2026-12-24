# A release is cut only from a main its checks proved, and goes out only from a commit they proved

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

Asking only when the version is raised is not enough. A release that fails goes
on from main's newest commit: 3.50.1, 3.50.2, 3.50.4, 3.50.5, 3.51.0, 3.51.1 and
3.51.2 were all published from a later commit than their first run used. So the
release run asks the same question for the commit it really releases, before it
builds anything, and the release supervisor starts no run without that answer. A
person can release without it (`--unproven`), and the run's page then says so.

Enforced by:
- `scripts/release-readiness.test.mjs`
- `scripts/release-preflight.test.mjs`
- `scripts/release-supervisor.test.mjs`
- `scripts/release-arguments.test.mjs`
- `assertReleaseProof` in `scripts/workflow-contract.mjs`
- `proveMain` in `scripts/release-readiness.mjs`
