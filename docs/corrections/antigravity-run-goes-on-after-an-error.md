# An Antigravity run that already did work goes on in a new session when Google or agy fails in the middle of it

Google answered one request of an 18 minute run with a bare 400 "Request
contains an invalid argument." after 87 accepted ones. FLUJO ended the run, and
the person had to notice and start it again. Every finished step is in FLUJO's
transcript, so a new agy session goes on from there. A request Google never
accepted still ends at once, and so does anything only the person can solve.

agy builds its own request after an answer it could not use, and FLUJO had
deleted agy's record of it, so nobody could see what Google refused. A copy of
that record now stays for a week in the profile's `refused` folder.

Enforced by:
- `__tests__/model/antigravityRestart.test.ts`
- `__tests__/model/antigravityCliAdapter.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts` (the record stays a week)
- `AntigravityRestarts` in `src/backend/services/model/adapters/antigravityRestart.ts`
