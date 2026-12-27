# New-item automations remember the complete active feed

A source with more items than one page must not make unchanged items look new again because an arbitrary count evicted their IDs.

Enforced by:
- `__tests__/scheduler/mcpPollTrigger.test.ts`
