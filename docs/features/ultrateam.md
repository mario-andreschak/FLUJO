# Ultrateam: a team of agents in your chat

Some jobs are too big for one agent: a guide with several chapters, a website with
many pages, research on several questions. Type `/ultrateam` and the job in a chat,
and the chat's agent sets up a team to do it:

- **a lead**, who splits the job into pieces, hands each builder one, and puts the
  pieces together at the end;
- **builders**, who each do one piece;
- **one reviewer**, who checks every piece and the whole. Work only counts once the
  reviewer accepts it. Anything sent back goes to its builder again.

The team works on a FACTORY job board in your workspace. FACTORY is FLUJO's engine
for teams of agents; you need nothing extra for it.

## Start a team

1. Open a chat with an agent (or a Quick Chat).
2. Type `/ultrateam` and the job, for example:
   `/ultrateam Write a short guide for new bakers in three parts.`
3. The agent proposes the team: a name, a role and instructions for each member.
   It may give a member another AI or fewer apps. A member never gets apps the
   chat's agent does not have.

When a step's Ultracode setting is **always**, the agent may also decide on its own
that a job needs a team.

## Watch it work

A **team card** shows above the message box:

- each member with its role and what it is doing: *working*, *waiting* (it uses
  no AI while it waits), *done* or *stopped*, with how many turns it took;
- the board's tasks in four columns: *To do*, *Doing*, *In review* and *Accepted*,
  with each task's checklist ("2 of 3 done") and how many times it was handed in;
- the team's messages: members ask each other and you questions, report progress
  and blockers, and point at someone with `@name`.

Buttons on the card pause or resume the whole team, stop it, or stop one member.

Each member is a real conversation of its own. You find them in **Chain Chat**,
named after the member and its role (for example "ana · Ultrateam builder").

The **Waves** page's **FACTORY** view lists every chat team of the workspace,
live, with a link back to its chat. It shows FACTORY's cloud swarm fleets the same
way (see [FACTORY in the Wave Observatory](./factory-wave-observatory.md)).

## How it ends

When the reviewer has accepted the whole job, the lead's answer comes back into the
chat, and the chat's agent writes the final answer for you. Questions a member sends
to you arrive in the chat the same way; the agent answers them for the team.

If you press **Stop** in the chat, the team pauses instead of spending more; resume
it from its card. A team keeps going after FLUJO restarts.

## A team for a meeting

A [meeting or a second opinion](./second-opinions.md#a-team-that-works-for-a-meeting)
can have a team too. It reports to the meeting instead of a chat, and pauses when the
meeting is stopped.

## Outside members (off by default)

A builder or the reviewer can also be a **Claude Code** or **Codex** worker running
on this computer. These outside members get full access to the computer, with no
questions asked, so they are switched off until you allow them in **Settings →
Advanced → Ultrateam** ("Let teams use Claude Code or Codex as members"), with the
folder they may work in (`PUT /api/ultrateam/settings` does the same).
The agent then names the program and the folder for that member.

## For developers

- The chat's agent gets the tools `team_start`, `team_status`, `team_message` and
  `team_stop`; members get FACTORY's own board tools, bound to their name
  (`factory_workflow`, `factory_submit_workspace`, `factory_review`,
  `factory_message`, `factory_inbox`, `factory_task_progress` and others).
- `GET /api/ultrateam?conversationId=<id>` returns a chat's teams as the card shows
  them; `PATCH /api/ultrateam/<teamId>` with `{"action": "pause" | "resume" | "stop"}`
  or `{"action": "stop-member", "member": "<name>"}` changes one.
- The board lives in the workspace's data folder under `ultrateam/<teamId>/`.
- `npm run journey:team` checks it end to end with free local stand-in AIs.
