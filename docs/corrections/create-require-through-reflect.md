# Code under `src/` reads `createRequire` with `Reflect.get`, never as a named import

Webpack takes over `import { createRequire } from 'node:module'`. When the
argument is not fixed text, it only warns "module.createRequire failed parsing
argument" and compiles the call to `undefined`. Jest and plain `node` never
see this, so code mode (`run_tool_script`) failed in every built FLUJO from
3.48.11 to 3.49.2 while its tests passed (#1641). Import the module whole
(`import * as nodeModule from 'node:module'`) and read the function with
`Reflect.get(nodeModule, 'createRequire')`. Anything that only breaks in the
built app needs a check that runs the production build, like the code mode
step file below.

Enforced by:
- `flujo/create-require-through-reflect`
- `docs/feature-map/steps/agents-code-mode-run.json`
- `scripts/feature-steps/setups.mjs`
