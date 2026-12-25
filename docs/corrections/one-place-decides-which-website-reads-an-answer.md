# One place decides which website may read an answer

Each `/v1` route set its own `Access-Control-Allow-Origin`, and every new one copied the line.
Which website may use FLUJO is the choice of the person, so no route can know it. `src/proxy.ts`
asks `src/backend/services/websites/door.ts`, which names the one website that was let in. A
new address for programs goes into `PUBLIC_OPENAI_EXACT_PATHS` and sets no such header.

Enforced by:
- `flujo/websites-through-door`
- `tooling/eslint-plugin-flujo/rules.test.mjs`
- `__tests__/security/websites.test.ts`
- `__tests__/security/routeGuardDrift.test.ts`
