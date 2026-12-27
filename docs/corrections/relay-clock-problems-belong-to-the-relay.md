# Relay clock problems belong to the relay

When a relay refuses a call because its clock is wrong, the activity line names that relay. The target machine does not inherit the relay's clock problem, and the call may try another route. When the target itself says that its clock is wrong, the line names the target, whichever relay passed the call on.

Enforced by:
- `__tests__/fleet/fleetManyRelays.test.ts`
