# What waits on a linked machine is shown from the last known list, with the machine's name and the time of it, and the list never waits for a machine

There is one list of what needs the person. It also has what waits on the
linked machines, and a list made from calls to all of them would be as slow as
the slowest and lose everything of a machine that is away. So each machine is
asked on its own, beside the list; its last answer is kept, also over a restart,
and carries `knownAt` once the machine is silent. An answer goes to the machine
that asked. The first one counts, and `by` tells the second person where it was
given. An answer for a machine that is away is kept by FLUJO, not by the open
page, and sent when the machine is back. An approval that a chat here already
asks for is not listed a second time from its machine.

Enforced by:
- `__tests__/fleet/needsYouOnMachines.test.ts`
- `__tests__/api/needsYouRoute.test.ts`
- `__tests__/frontend/components/chatList/elsewhere.test.tsx`
