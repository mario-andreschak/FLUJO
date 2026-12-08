# A built-in app's update lock proves it is alive by staying fresh

The lock that stops two FLUJOs from updating a built-in app's workspace copy at
the same time trusted the process number written in it. Windows hands out
process numbers again quickly, so a lock left by a crashed FLUJO could look
held for 10 minutes, and every start of that app waited 2 minutes first (#1574
review). The holder now rewrites the lock every 5 seconds, and a lock nobody
refreshed for 30 seconds is taken over whatever its process number says. A
short "folder is still being deleted" refusal from Windows counts as "try
again", not as a failure.

Enforced by:
- `__tests__/workspace/shippedWorkspacePackages.test.ts`
