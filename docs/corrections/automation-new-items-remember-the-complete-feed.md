# New-item automations remember the complete active feed

A source with more items than one page must remember every active ID. IDs that left the feed stay known too (four times the size of the feed, at least 10,000), so an old entry that moves back into a "newest 20" view, or a feed that was empty for a moment, starts nothing.

Enforced by:
- `__tests__/scheduler/mcpPollTrigger.test.ts`
