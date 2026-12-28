# Website pages share one header and footer, and offer every download

A page that is written anew as a whole easily loses the menu, the footer, its styles or the downloads, and no diff shows
that. So every page that uses `githubpages/assets/site.css` carries the same header and footer as
`githubpages/features/index.html` and names only classes that style sheet has. The front page and the start page link every
installer that `docs/start-here/desktop.md` and `docs/start-here/windows.md` offer. Pictures of FLUJO on the website come
from `npm run docs:pictures`, which takes all of them anew.

Enforced by:
- `scripts/check-marketing-site.test.mjs`
- `scripts/docs-pictures.test.mjs`
