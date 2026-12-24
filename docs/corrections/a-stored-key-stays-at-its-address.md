# A stored AI key goes only to the origin (scheme, host, port) and provider it was saved for

A key saved for one provider was tried against an address or provider that was
only typed in the form, and it stayed with an AI model whose address changed.
Every place that pairs a stored key with a requested address asks
`keyForDestination`. For any other place the rest is saved and FLUJO asks for
the key again. Whoever saves a model for someone (a copy, a restore, a package)
passes the `keyNeeded` of the answer on.

Enforced by:
- `__tests__/model/keyDestination.test.ts`
- `__tests__/model/modelRestApi.test.ts`
- `__tests__/model/providerModelService.test.ts`
- `__tests__/model/keyStaysAtItsOrigin.test.ts`
- `__tests__/sharedItems/keyStaysHome.test.ts`
- `__tests__/frontend/components/ModelModalKeyStaysHome.test.tsx`
- `keyForDestination` in `src/backend/services/model/storedKey.ts`
