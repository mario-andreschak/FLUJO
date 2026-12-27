# Watched changes wait until they are delivered

A URL or app polling baseline advances only after the detected change reaches its target. A fixed number of failed attempts must not discard it. After three failed runs the same change waits with growing pauses (5 minutes up to 6 hours), because every run may cost money; another change is tried at once.

Enforced by:
- `__tests__/scheduler/mcpPollTrigger.test.ts`
- `__tests__/scheduler/urlWatchTrigger.test.ts`
