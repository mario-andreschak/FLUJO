# The AIs a key brings are ones FLUJO knows

FLUJO names a few AIs itself, for a service that cannot be asked for its list.
The names stood in two places that were changed at different times, so a new
person was given AIs of the year before. Each name in `TEMPLATES` must also be
in the `defaultModels` of its service in `src/shared/types/model/provider.ts`;
the test says which file to change.

Enforced by:
- `__tests__/model/connectionWizardCatalog.test.ts`
- `defaultModels` in `src/shared/types/model/provider.ts`
