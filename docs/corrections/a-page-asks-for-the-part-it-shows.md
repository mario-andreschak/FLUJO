# A page asks for the part it shows

The page of an agent with memory got all of its notes and opened every finished work, so it grew slower with every day the
agent worked. It now asks for its parts: `/v1/personas/{id}/page`, `/notes` and `/history` answer from the small lists,
with the filters, and open only the records that are shown. Only a search for words reads every note, because the small list does
not hold their text. A list that can grow says how many there
are, brings the first ones and gets the next ones with "Show more".

Enforced by:
- `__tests__/frontend/components/AgentWithMemory/AgentMemory.test.tsx`

Verified by:
- `__tests__/enduringAgents/personaPage.test.ts`
