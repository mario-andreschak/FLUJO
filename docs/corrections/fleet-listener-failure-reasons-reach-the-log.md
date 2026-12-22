# Why a call through the fleet listener failed is written to this computer's log

A caller on another computer gets only a fixed message ("FLUJO on this computer
did not answer."), never the inner reason (code scanning alert #502). The reason
must then still reach this computer: the listener hands it to `onCallFailed`,
and `reach.ts` writes it with `log.error`. The first version used `log.warn`,
which the default log level (`FEATURES.LOG_LEVEL`, ERROR) never writes, so the
reason was lost everywhere. No reason is reported for a call whose caller left
before FLUJO answered.

Enforced by:
- `__tests__/fleet/fleetReach.test.ts`
- `__tests__/fleet/fleetListener.test.ts`
- `onCallFailed` in `src/backend/services/fleet/listener.ts`
