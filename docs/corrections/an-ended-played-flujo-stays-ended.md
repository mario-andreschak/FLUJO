# In a walk that restarts FLUJO, nothing of the ended one goes on

A walk ends and starts FLUJO inside one process, and the test server ends the timers of the one that ended. Eight walks
put Node's own timers back in after every restart. From then on the every-minute upkeep of the ended FLUJO went on and
wrote into the memory of the next one, which then waited forever: about one run in fifty, always at the turn of a minute
(December 29, 2026). It looked like a hang of FLUJO, on GitHub and on two other computers.

A test takes the parts of Node with `takeNodeParts` from `__tests__/helpers/nodeParts.ts`, once and before the start.

Enforced by:
- `__tests__/helpers/realChatServer.test.ts` (the test server refuses to end a FLUJO whose timers were replaced)
