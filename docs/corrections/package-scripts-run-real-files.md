# Every `package.json` script runs a file the repository has

`check:parallel-mcp:no-oauth` pointed at a script that was never committed and
stayed in `package.json` for four months. A script name that leads nowhere
looks like a check that exists.

Enforced by:
- `npm run check:repo-hygiene` (`scripts/check-repo-hygiene.mjs`)
- `scripts/check-repo-hygiene.test.mjs`
