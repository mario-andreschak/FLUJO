# A feature map step that works only under a condition says "(needs …)"

The release sweep skips a driving step only when "(needs …)" follows its bold label. The Waves step
"Check the FACTORY view" said "(only on an instance started with the FACTORY settings)", so the
3.49.1 sweep ran it on a fresh FLUJO, where the "FACTORY swarm" button is hidden on purpose, and
filed it as a bug (#1623).

Enforced by:
- `checkConditionalSteps` in `scripts/check-feature-map.mjs`
- `scripts/check-feature-map.test.mjs`
