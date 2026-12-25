# A value set in Settings counts as the person's own; only a value given to FLUJO from outside locks a field

Settings, Advanced writes into the environment of FLUJO, so a value found there
says nothing about who set it. A setting has one place. A value from Advanced
moves there once.

Enforced by:
- `__tests__/backend/registry/advancedAddress.test.ts`
