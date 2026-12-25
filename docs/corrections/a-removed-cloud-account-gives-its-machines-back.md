# A removed cloud account gives its machines back

Connecting an account again was only noticed when the provider told the same
name both times, and only in the moment of connecting. RunPod often tells no
name, so its machines could never be woken or deleted again. Every answer of a
provider settles which removed account it is: by the name, or by asking whether
it has one of the machines. Never guess: a wrong account answers "no such
machine", and FLUJO would take one that still costs money for deleted.

Enforced by:
- `settleRemoved` in `src/backend/services/fleet/accounts.ts`
- `__tests__/fleet/machines/accounts.test.ts`
