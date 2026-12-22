# An A2A peer and its relay model always keep one working credential pair

Refreshing or registering an existing A2A peer keeps its working relay token.
Peer changes are serialized, and a token rotation first saves both accepted
hashes, then changes the model, then retires the old hash. A crash between saves
therefore leaves the old or new model key usable. A failed save restores both
records and a failed rollback is reported. Mutation and rollback decisions read
the stored model catalog strictly; a catalog read failure cannot be mistaken for
an absent model and cannot delete either side of the pair.

A saved bearer token never follows a peer to another origin without being entered
again. Two same-named peers receive distinct local model display names, and a
relay model that is already gone counts as removed. Discovery, refresh, and
deletion share the same bounded mutation lock, so a delayed refresh cannot
resurrect a peer after the person deletes it. The mutation lock lives on
`globalThis`, so separately loaded copies of the route module share it. Refresh
also preserves a display name the person chose for the relay model.

Enforced by:
- `__tests__/a2a/a2aRoutes.test.ts`
- `src/backend/services/a2a/peers.ts`
