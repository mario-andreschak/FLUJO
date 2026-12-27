# User guides name only things that exist

A user guide can outlive a renamed page, button, route, command or file. A deletion example can also keep an error that no longer describes the ordinary request.

Keep the first-use pages in `USER_DOC_FILES` in `scripts/check-docs-claims.mjs`. The check reads the app routes, package scripts, repository paths and English words from the seven-language catalogs. It also checks that deleting an agent or app without a plan moves it to trash now, while a supplied plan that is stale gets the documented conflict.

Enforced by:

- `scripts/check-docs-claims.mjs`
- `scripts/check-docs-claims.test.mjs`
- `npm run check:docs-claims`
- `npm run test:checks`
