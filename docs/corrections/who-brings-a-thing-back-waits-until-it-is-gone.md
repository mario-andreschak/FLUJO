# Who brings a deleted thing back waits until its deletion is through

A deletion has two steps: the thing is written into "Recently deleted", and then it is taken out of its place. Apps,
agents, agents with memory and tests of instructions could be brought back between the two. They were found in their
place, so the entry left the trash, and then the deletion took them away for good.

Delete with `moveToTrash(what, takeAway)`. It lets nobody bring the thing back before `takeAway` has ended. `putInTrash`
alone is for a service that does both steps under a lock of its own and brings the thing back under the same lock.

Enforced by: `__tests__/trash/backWhileItGoes.test.ts`, `__tests__/trash/trashService.test.ts`
