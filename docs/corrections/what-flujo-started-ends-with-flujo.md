# What FLUJO started ends with FLUJO, also when the window is closed or FLUJO is killed

Closing the console window on Windows gives FLUJO five seconds, and a killed or
crashed FLUJO gets none. Both left commands running that nobody saw any more.
Everything FLUJO starts therefore inherits a mark in its environment. The
launcher, or else the next start, ends what carries it. The launcher does so
whenever the server did not end with 0: an end that leaves tools at work must not.

Start programs with FLUJO's own environment. A program that gets one built from
nothing also needs `endsWithFlujo()`.

Enforced by:
- `scripts/programs-end-with-flujo.test.mjs` (a killed server with real programs)
- `__tests__/process/ownPrograms.test.ts` (the next start ends what a killed FLUJO left, and leaves another FLUJO alone)
- `scripts/ending-acceptance.mjs` (the built FLUJO with a chat at work: window closed, Ctrl+C, every part of it killed)
