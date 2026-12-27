# Watched changes wait until they are delivered

A URL or app polling baseline advances only after the detected change reaches its target. A fixed number of failed attempts must not discard it.

Enforced by:
- `__tests__/scheduler/mcpPollTrigger.test.ts`
- `__tests__/scheduler/urlWatchTrigger.test.ts`
