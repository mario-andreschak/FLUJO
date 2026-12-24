# A file that is stored in a compressed form can still be searched by the clean-up

The clean-up removes what is left of a deleted chat only when no file mentions that chat. A file it cannot
read inside counts as mentioning nothing, so a new compressed format would let it delete things that are still
in use. When you store something compressed below the workspace folder, teach `idsInFile` in
`src/backend/services/storageCare/leftovers.ts` to read it, and never split an id between two pieces.

Enforced by:
- `__tests__/backend/services/storageCare.test.ts`
- `__tests__/flow/modelTurnText.test.ts`
