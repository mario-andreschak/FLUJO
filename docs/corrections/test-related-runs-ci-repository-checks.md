# `test-related` runs the quick repository checks CI runs, read from the CI workflow

On Dec 8, 2026 main went red four times from checks only CI ran: a rule file
naming a missing file (`check:corrections`), an unapproved test skip, a version
pin, and a shrunk file whose ceiling had to come down (`check:hotspots`).
`node scripts/test-related.mjs` now runs every command of the `lint` and
`workflow-contract` jobs in `.github/workflows/verify.yml` first, except the
few it names as slow with a reason; ESLint runs on the changed files and
`check:routes` runs when an API route changed. A check added to those jobs
later runs before merging without anyone listing it twice.

On Dec 21 and 22, 2026 a type error in a test turned main red twice (#1984),
because the type check runs in a CI job of its own. It takes about 15 seconds,
so `npm run typecheck` now runs here too as soon as any code, package or type
setting changed.

Enforced by:
- `scripts/repository-checks.test.mjs`
- `plannedChecks` in `scripts/repository-checks.mjs`
