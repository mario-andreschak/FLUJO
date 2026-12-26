# Somebody who signed in counts the same at the computer and away from it

Agents with memory, meetings and automations asked "does this request come from
this computer?". That stood for "is this the person FLUJO belongs to?" while
nobody could sign in. With sign-in on, it shut everybody out who worked from
another computer. `assertLocalRequest(request, { strictLoopback: true })` now
accepts the signed-in person of a request that passed `gateAccountRequest`, and
their rights decide the rest.

Only the screen, the key that opens every workspace and proof that two programs
run on the same computer still need this very computer: `thisComputerOnly`. Its
answer carries the code `THIS_COMPUTER_ONLY`, which the page says in words.
Never compare hosts, exposure or proxy headers in a route.

Enforced by:
- `assertLocalRequest` in `src/utils/http/localRequest.ts`
- `__tests__/accounts/awayFromTheComputer.test.ts`
- `__tests__/architecture/localRequestChecks.test.ts`
