# A published package depends on published packages, never on a folder inside itself

FLUJO had `packages/avatar-sdk` under `dependencies` as `file:packages/avatar-sdk`. npm turns that into a link inside the installed package. When a newer version is published, `npx flujo-ai` replaces the stored one, finds the old link without its folder and ends with "Cannot destructure property 'package' of 'node.target'", on every start from then on. Everybody who had ever started FLUJO with npx was locked out by the next release. The build takes the folder in, so it belongs under `devDependencies`.

Enforced by:
- `scripts/published-dependencies.test.mjs`
