# A fixed number never refuses work, cuts it silently or throws it away

A number may decide how much is held in memory at once, how much is shown at
once with a way to the rest, or how many things run at once while the others
wait. It never decides how much a person or an AI may have: a queue of a test
bench dropped its oldest tasks after 5,000, a skill beyond 64 KB was refused,
an agent program stopped after 256 turns of one goal, a message in a team was
refused above 20,000 characters, and the AI that builds agents was told of only
15 of the agents there are.

What is too large for the AI's context window is kept as a file of the chat and
named with `read_resource`; a list says how many more there are and how to ask
for them; texts that share one place are shortened together with `shortenToFit`
in the room the AI has. What a person types into a settings field has a least
value and no greatest one. A number that protects from an outside program, such
as a website, an app or another person, stays, and its message says in plain
words what happened.

Enforced by:

- test `__tests__/flow/generationContext.test.ts`
- test `__tests__/flow/visualGeneration.test.ts`
- test `__tests__/flow/flowSpecCompiler.test.ts`
- test `__tests__/flow/nativeToolBroker.test.ts`
- test `__tests__/flow/nativeOriginalHost.test.ts`
- test `__tests__/flow/agentMessageReceipts.test.ts`
- test `__tests__/flow/deferredTools.test.ts`
- test `__tests__/flow/agentCapacity.test.ts`
- test `__tests__/harness/worker.test.ts`
- test `__tests__/ultrateam/teamTasksRealBoard.test.ts`
