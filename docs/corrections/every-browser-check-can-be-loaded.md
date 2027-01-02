# Every browser check can be loaded before a change is merged

Playwright loads all files of a run first. One file it cannot load ends the whole run, and no check in it is tried. A
static import of `bin/remove-folder.mjs` in a TypeScript helper did that to every browser check at once, and only the
full check would have said so, hours after the merge.

Enforced by:
- `npm run check:browser-checks`
