# Agents start a team only when the person switched that on

A team is several paid agents at work. In a chat its agent gets `team_start` only when
the person asked for a team or switched it on. The agents of every meeting could propose
a team and vote for it, so agents alone could start one. The motion is now offered and
accepted only with `policy.ultracode: "on"`, and the start checks it again, because an
older meeting or a crafted call can hold such a motion too. The person's own ways to
start a team do not depend on it.

Enforced by:
- `__tests__/flow/meetingTools.test.ts`
- `__tests__/meetings/meetingTeams.test.ts`
- `agentsMayStartTeams` in `src/backend/execution/flow/handlers/meetingTools.ts`
