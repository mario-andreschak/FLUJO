# Windows share one connection and one watch also without https

`navigator.locks` exists only at encrypted addresses. A phone that opened FLUJO in the home
network had none, so each of its windows held a connection of its own and none watched while
hidden. Code that wants one window to do something for all asks `holdLock`, which agrees over
`BroadcastChannel` where the browser has no locks.

Enforced by:
- `__tests__/frontend/components/windowLock.test.ts`
- `__tests__/frontend/components/chatStore/following.test.ts`
- `holdLock` in `src/frontend/utils/windowLock.ts`
