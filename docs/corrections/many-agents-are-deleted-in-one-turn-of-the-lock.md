# Many agents are deleted in one turn of the lock

Deleting 326 agents took 90 seconds, because each one read all agents, all
automations and everything else that uses an agent again and waited for the lock
of the agents by itself. `agentsTogether` in the deletion of several things
gives them one reading and one turn, 64 at a time, and goes on one by one where
that fails. Give a new kind of thing that is deleted by the hundred the same.

Enforced by:
- `__tests__/trash/deletions.test.ts`
- `__tests__/api/deletionsRoute.test.ts`
