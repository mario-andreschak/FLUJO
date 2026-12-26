# The answer of an automation finds the person who asked for it

An automation that worked every Monday told nobody: its answer stood three clicks deep
in "Last runs". What an automation comes to stands in the list of chats as one entry
with the newest answer, whatever starts it and however often. A new kind of start or run
goes through `src/backend/services/scheduler/listedAutomations.ts`; it never gets a list
of its own. Automations from before keep what their person had chosen.

Enforced by:
- `__tests__/scheduler/oneEntryPerAutomation.test.ts`
