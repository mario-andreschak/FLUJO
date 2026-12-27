# What could not be read is not gone: a list says when it is not whole, and what a person chose stays until it is known

The setup of a new chat took agents that could not be read for "no agents", and
then a separate copy of a folder for deleted because Git did not answer. The chat
silently got another agent, or worked in the folder the copy should protect. An
answer now tells "there is none" from "could not be read" (`gitFailed`), a failed
look-up rejects instead of giving an empty list, and only a full answer takes
something away. An agent whose file was busy or damaged counted as deleted the
same way: `flowService.getFlow` now gives `null` only when there is no file, and
throws `AgentNotReadableError` otherwise. The list of AIs did it too: a busy file
looked like a FLUJO without any AI, and a chat like one whose AI was deleted.
`loadStoredModels` throws `AisNotReadableError` now, and a route answers 503, so a
page keeps the list it has. It is the only reader: a step of an agent reads through it too (`admitCatalogModel`), waits and
asks again.

Enforced by:
- `__tests__/flow/agentThatCannotBeRead.test.ts`
- `__tests__/model/modelsThatCannotBeRead.test.ts`
- `__tests__/projects/projectsRoute.test.ts`
- `__tests__/projects/projectGit.test.ts`
- `__tests__/frontend/chat/setup/services.test.ts`
- `__tests__/frontend/chat/setup/startPage.test.tsx`
