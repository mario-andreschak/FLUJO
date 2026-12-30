# An agent that is called through a tool knows who called it

FLUJO's own tools run in a program of their own, and a call comes back to FLUJO over the network. What the
server remembers for the work at hand (an `AsyncLocalStorage`) does not reach it. The guard against agents that
call each other in a circle stood on that and never stopped one. Take the callers from the run that calls
(`runOfOwnerScope`, `liveRunState`) and hand them on in the state of the new run.

Enforced by: `__tests__/flow/agentsThatCallEachOther.test.ts`
