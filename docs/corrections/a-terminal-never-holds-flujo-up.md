# A terminal never holds FLUJO up

A click into the window of a terminal on Windows marks text there, and until a key is pressed Windows holds up every program that
prints to it. Ctrl+S does the same everywhere. FLUJO prints on the thread that does all of its work, so the page answered nobody and
every chat stood still.

What FLUJO says in a terminal is printed by a thread of its own (`printBesideTheWork` in `bin/terminal-output.mjs`). The server loads it
before anything else (`bin/server-output.mjs`), and both launchers call it before they start the server. Whoever ends a launcher in a
way that gives no `exit` calls `untilPrinted` first, so that the last lines are there.

Enforced by:
- `scripts/terminal-output.test.mjs`
- `productionNodeArgs` in `scripts/launch-next.mjs`
