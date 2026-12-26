# FLUJO opens no sign-in page that nobody asked for

agy opens Google's sign-in page by itself as soon as it is asked for its models
and nobody is signed in, and it has no setting against that. FLUJO asked it at
every start and when somebody only looked at "Google Antigravity" under "Add an
AI". Nothing FLUJO does by itself may start agy on the Google account: only
"Use", "Sign in with Google", "I am signed in", "Test it" and a run do. Once a
sign-in was found missing, no run and no list tries it again, also after a
restart: only one of the four presses does. For Codex and Claude Code, FLUJO
only looks whether a sign-in is there.

Enforced by:
- `__tests__/model/subscriptionAutoSetup.test.ts` (nothing at a start)
- `__tests__/model/antigravityAcpPool.test.ts` (known after a restart)
- `__tests__/model/antigravityCliDiscovery.test.ts` (only what the person asks for)
- `__tests__/frontend/chat/setup/startPage.test.tsx` (nothing before a press)
