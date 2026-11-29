# Every installed package runs on every Node version FLUJO promises, and an update held back for that reason is taken as soon as FLUJO stops promising the Node version it lacks

Dependabot offered unpdf 2 (#1455), which needs Node 24 while FLUJO still promises Node 22. An agent noticed by reading `engines` by hand and kept the lesson in a memory note, so the next update would only be caught if the next agent read that note.

Enforced by:
- `npm run check:dependency-engines` compares every entry in `package-lock.json` with the Node range under "engines" in `package.json` and checks each hold in `scripts/dependency-holds.json`
- `scripts/check-dependency-engines.test.mjs`
