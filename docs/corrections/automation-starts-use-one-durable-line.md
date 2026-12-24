# Automation starts use one durable line

A scheduled start, held event, webhook or Run now click must not disappear because another run is active, the scheduler is paused, a queue reached a count, or the app restarted. FLUJO writes every accepted start to one ordered line on disk before acknowledging it. The line has no fixed count or age cutoff, survives restart, exposes its waiting count and oldest wait time, and drains in arrival order as the machine allows. Only a policy explicitly saved on the automation may skip a start.

Enforced by:
- `__tests__/scheduler/overlapStrategy.test.ts`
- `__tests__/scheduler/exclusiveMode.test.ts`
- `__tests__/scheduler/claudeChannelTrigger.test.ts`
- `__tests__/scheduler/mcpEventPushPollTriggers.test.ts`
- `__tests__/scheduler/mcpEventTrigger.test.ts`
- `__tests__/scheduler/webhookRoute.test.ts`
- `src/backend/services/scheduler/startLine.ts`
