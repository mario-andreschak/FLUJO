# A test of an agent touches nothing real, waits instead of failing, and says what it proves

Improving agents used to refuse steps it could not repeat, stop for good when a plan was empty or
FLUJO was closed, and call four examples an "accepted" result. Now every step can take part. A tool
answers with what a chat recorded or a person wrote, or really runs when the person named it for this
test. A person, a signal and other agents are stood in for, and the evidence says who answered.

An empty plan, a busy AI or a restart leaves the test waiting with every answer kept. It only asks a
person when a real tool may have run in a try that did not end: no try with a real tool is repeated by
itself. An AI that thinks for long is waited for like in a chat: a silence never breaks off a question that is paid for.
Only a comparison of agents (`/api/harness/comparisons`, no page uses it) still stops a case that went quiet, see `watchQuiet`.
An example the agent fails on is
left out instead of ending the test. Next to a better version stands how many
new examples it was checked on and in how many other requests it can still be worse.

A new kind of step needs its answer for tests in `src/backend/services/harness/executionScope.ts` and
a case in the test below.

Enforced by:
- `__tests__/harness/service.test.ts`
- `__tests__/harness/engine.test.ts`
- `__tests__/harness/examples.test.ts`
- `__tests__/harness/quiet.test.ts`
- `docs/feature-map/steps/improve-agents-journey.json`
