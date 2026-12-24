# A new note of an agent joins a stored one only when both say the same with the same words

"The customer Meyer wants all invoices as PDF" and the same sentence about Huber
are more than 80 % alike. FLUJO used to add the second to the first, so the note
about Huber was stored nowhere and the agent was told that it was saved. The job
that merges stored notes had made the same mistake before (#2027).

- No number for "how similar" tells a different customer, amount or a "not" from
  other wording. In 245 labelled pairs the old rule joined 154 that say something
  else.
- Only what is typing and not meaning is ignored: spaces, the kind of quotation
  mark or dash, a full stop at the end, a capital letter at the beginning.
- In doubt the note waits for review as its own. One note too many costs a click,
  a lost one cannot come back.
- The agent is told what happened: a new note, or which stored one says it already.

Do not add word lists for a language. Add pairs to
`__tests__/fixtures/memory-ranking/note-pairs-v1.json` first.

Enforced by:
- `memoryStatementKey` in `src/backend/services/enduringAgents/memoryDeduplication.ts`
- `__tests__/memory/notePairs.test.ts` (the labelled pairs in all seven languages)
- `__tests__/flow/personaTools.test.ts` (what the agent is told)

Verified by:
- `__tests__/enduringAgents/memoryKernelDeduplication.test.ts` (what is stored)
