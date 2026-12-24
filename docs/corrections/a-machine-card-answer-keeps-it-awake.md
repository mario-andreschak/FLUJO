# A machine card answer keeps it awake

A machine that says it is not working is put to sleep at once, so it may only
say that when it knows. Whether it works comes from the chats in memory and the
team records, never from an older value or an empty list; while the records are
not known, the machine counts as working.

Before the third description that ran out of time can put a billed machine to
sleep, check its signed machine card. A card that answers as the linked machine
keeps it awake, and the person is told once.

Enforced by:
- `isWorking` in `src/backend/services/fleet/overview.ts`
- `machineCardAnswers` in `src/backend/services/fleet/routes.ts`
- `__tests__/fleet/fleetDescribe.test.ts`
- `__tests__/fleet/machines/power.test.ts`
