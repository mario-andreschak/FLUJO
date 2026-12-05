# A message already sent to a provider keeps its exact bytes on the next turn, so the old/recent boundary of wire compaction moves in whole steps and never one message per turn

A provider's prompt cache matches a request to an earlier one only while every
byte before the cached point is the same. Shrinking the message that crosses a
boundary which slides with every turn throws away the cache for everything after
it, so a long Claude conversation re-wrote up to 90k cached tokens on almost
every call (#1497, #1500: 3.1M of 12.7M input tokens in one chat were cache
writes, and prompts swung between 33k and 90k).

Enforced by:
- `__tests__/model/compactForWire.test.ts`
- `compactionBoundary` in `src/backend/execution/flow/handlers/compactForWire.ts`
