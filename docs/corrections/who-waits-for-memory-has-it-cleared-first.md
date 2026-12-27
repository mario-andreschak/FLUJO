# Who waits for memory has it cleared first

In a chat of 1,000,000 messages a message waited 24 to 31 seconds although
nothing else worked. A run begins only while a fifth of the memory is free, and
1.4 of the 3.5 GB in use were things nothing needed any more. V8 clears those away
when somebody asks for more memory. Here nobody did: everybody waited.

Whoever refuses work or lets it wait because memory is short calls
`clearUnusedMemory()` from `@/utils/freeMemory`. It works beside everything else and
makes a pause that is long against the work, so it can be called at every attempt.

Enforced by:
- `__tests__/flow/unusedMemoryHoldsNobodyUp.test.ts`
- `__tests__/utils/freeMemory.test.ts`
