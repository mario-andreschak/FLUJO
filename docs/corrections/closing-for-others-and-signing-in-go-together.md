# Turning sign-in off closes FLUJO for other computers with the same start

FLUJO was open for the phone, somebody turned sign-in off, and then FLUJO
answered nobody, also not the person in front of it. A FLUJO that other computers
can open needs a sign-in, so `turnSignInOff` and `chooseExposureNow` in
`src/backend/services/security/networkExposure.ts` change both in one step and
start FLUJO again. Do not turn off the one without the other.

Enforced by:
- `__tests__/api/networkExposureRoute.test.ts`
- `__tests__/frontend/components/closedForOthers.test.tsx`
