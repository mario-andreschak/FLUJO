# A sign-in lasts as long as FLUJO is used

A person who signs in on a device stays signed in there until they have not used
FLUJO on it for 30 days. The server decides that from the last use it noted; the
cookie only has to live longer. A new password, a sign-out from the list of
devices, and rights taken away end a sign-in at once.

Enforced by: `__tests__/accounts/sessions.test.ts`
