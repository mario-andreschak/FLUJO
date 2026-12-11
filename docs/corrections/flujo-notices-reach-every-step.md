# Every message FLUJO adds to steer a step reaches that step in every input mode, is never mistaken for the person's correction, and is counted in Statistics

The unattended nudge and the turn-limit summary request were plain user
messages (#1701). A step with isolated input then lost the notice and its own
tool round; a step with latest-message input saw only the notice, without the
request or its last reply. FLUJO's notes also counted as the person's
corrections when a long chat was summarised. Build every such message with
`pushStepNotice` or `flujoControlMessage` in
`src/backend/execution/flow/flujoControlMessage.ts`: it marks the message
`injected` and `flujoNotice`, names the step, and records a `model.steering`
statistic. Retries that add no message are counted with `recordFlujoNotice`.

Enforced by:
- `__tests__/flow/injectedControlMessages.test.ts` (fails when flow code pushes a user message onto the conversation directly)
- `__tests__/backend/statistics/aggregation.test.ts`
- `__tests__/flow/providerAttemptRevisions.test.ts`
