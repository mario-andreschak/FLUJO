# The app FLUJO acts for whoever uses it

The tool server `flujo` calls FLUJO back over the network of this computer. With
sign-in on, it was nobody and got nothing: every agent that uses FLUJO said
"Sign in to continue". Never give it a password, a saved token or the rights of
an admin. FLUJO puts a new sign on every request it sends to that program. The
sign stands for the person or automation the request works for, opens only the
routes its tools call, and is worth nothing once the request is answered. It is
in no file and no list. What the person may do is looked up at each call, so it
ends when they lose their rights.

Enforced by:
- `attachRunSigns` in `src/backend/services/accounts/runSign.ts`
- `decideBackgroundRouteAccess` in `src/backend/services/accounts/access.ts`
- `__tests__/accounts/runSign.test.ts`
