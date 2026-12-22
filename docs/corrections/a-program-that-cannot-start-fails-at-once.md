# Waiting for a program to end must not wait for `exit` alone: a program that cannot be started never sends it

When the program or its working folder is missing, Node reports `error` and
`close` but never `exit`. A stop that waited for `exit` first blocked the caller
for 77 seconds, hid the real error (`ENOENT`) and kept the lease on the Codex
program until FLUJO was restarted. Check `child.pid`: it is undefined when the
program never started.

Enforced by:
- `__tests__/model/codexAppServerProcess.test.ts`
- `__tests__/model/codexStandIn.test.ts`
