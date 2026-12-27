# Several people on one FLUJO

FLUJO can let several people use one installation, each with their own private
workspaces. It is off until an admin turns it on. While it is off, nothing
changes: there is no sign-in page and no new file.

Design and rules: [multi-user plan](../architecture/multi-user-plan.md) and
[multi-user contracts](../architecture/multi-user-contracts.md).

## Turn it on

In FLUJO: **Settings → People**. Keep the suggested sign-in name
"owner" or pick your own, choose a password of at least 15 characters (a few
ordinary words in a row work well), then choose "Turn on sign-in". You become
the first admin, every existing workspace becomes yours, and this browser stays
signed in. This is also the way to protect a FLUJO that only you use: no
environment variables or command-line tools are needed.

On the server instead:

```sh
node bin/flujo.mjs users init anna          # npm package (data in ~/.flujo)
npm run users -- init anna                  # git checkout (data next to the app)
```

The command asks for the password twice. In scripts, pipe it in with
`--password-stdin`. Passwords never go on the command line.

If an owner sign-in policy (`FLUJO_OWNER_AUTH_FILE`) was set up, its API tokens
are copied to the first admin, so scripts and MCP clients keep working.

## What people see

- Everyone signs in at `/owner/login` with their name and password. A device
  stays signed in for 30 days after its last use. **Settings → People** lists the
  devices somebody is signed in on, each with **Sign out**. A new password, or
  rights taken away, ends the sign-ins of that person at once.
- A person sees only the workspaces they own. Someone else's workspace answers
  exactly like a workspace that does not exist.
- A person who owns no workspace yet gets one named after them at their first
  sign-in.
- Admins see every workspace, including "unassigned" ones (created while
  sign-in was off), and can give a workspace to a person.
- Everybody changes their own password in **Settings → People** with the old
  one. That signs them out everywhere else. For a forgotten one an admin sets a
  new one there; if nobody can sign in, see the command at the end.
- Admins see one row for each person: rename, a new password, admin or member,
  use of the computer, turn off, or **Remove for good**. Whoever removes somebody
  chooses where the workspaces of that person alone go: to the admin, or into the
  trash for 30 days. Chats, agents and automations in the workspaces of teams stay.
- When somebody else deletes the workspace of a person, that person reads who did it
  and until when it can come back.
- Settings show only what the person may use; in the place of the rest stands
  one sentence with who may.
- Wrong passwords slow that name down: 1 second, then twice as long each time,
  at most 15 minutes. It clears after a successful sign-in, a quiet spell or a
  restart. There is never a permanent lockout.

## When the keys of a workspace are locked

A workspace can protect its saved keys with a password of its own. After a start
they are locked until somebody types it. The window then says which workspace it
is and who can unlock it. A person who signed in can go to another workspace or
read the chats meanwhile; a message they send waits. As soon as one person unlocks
the keys, everything goes on in all windows by itself.

## Teams

A team shares whole workspaces. Admins make teams in **Settings →
People → Teams**; the admin and the team's owners then add people.

| Role in the team | Can do in the team's workspaces |
|---|---|
| Owner | Everything, also manage the team, show stored keys, back up and restore, and change what stands under "Privacy and access" in Settings |
| Member | Look at, change and run flows, models, MCP servers, chats and runs, and change the other settings; keys stay hidden (`********`) but work in runs, at the places the owner agreed to |
| Viewer | Only look; cannot change or run anything |

- **Add or invite.** "Add now" puts the person in at once; "Invite" lets them
  accept or decline first. The invitation stands under "Needs you" in their left
  column, and on the page of somebody who has no workspace yet.
- **Team workspaces.** A team owner (or admin) makes one under "New workspace
  for the team". An admin can also give an existing workspace to a team.
- **Looking only.** A viewer opens every page. Fields and switches are off,
  what would change something is not offered, and one line on top says whom to
  ask. What belongs to the person alone (language,
  colours, searching and sorting) works.
- **Delete a team.** The admin chooses who gets its workspaces, with everything
  inside. "Undo" makes the team again.
- **Remove someone.** They lose access at their next click, and open live views
  close within a second. Their page says that they can no longer open the
  workspace and leads to their own. What they were typing is not lost: they can
  copy it, and it is saved by itself if they are let in again. The same holds
  when a sign-in ends: after signing in again on the same page, the work goes on.
- **Two people editing.** When someone else has the same flow, model or MCP
  server open, the page says so ("Also here: Anna"). Each save sends only what
  you changed, so changes to different settings both stay. For the same setting
  the last change counts.
- **Change history.** Every change to a flow, model or MCP server in a team
  workspace is recorded with who made it and when, and any older version can be
  restored. The history of a deleted one stays as long as the trash can bring
  it back. Keys and passwords are never kept in the history; a restore keeps
  today's keys.
- **Copy into a team.** "Copy to a team workspace" on a flow, model or MCP
  server copies it without keys, tokens, passwords or private folders. The copy
  lists what the team still has to enter (for example its own API key) and the
  models or servers it uses that the team workspace does not have yet. A copied
  MCP server starts turned off.

## Programs with an API token

A program signs in with an API token of a person ("Your API tokens" in
Settings → People). It says which workspace it means with `?workspace=NAME` in
the address or the header `x-flujo-workspace`. When it names none, FLUJO takes
the only workspace the person has; with several, the answer (400,
`WORKSPACE_NOT_NAMED`) lists them.
## Shared values in a team

A secret shared value (**Settings → Values apps share**) goes only to places
that somebody who may see keys, the team's owner or an admin, agreed to: the
address of an app, of an AI model or of an outside agent, or the program that
gets the value as a setting.

- What the owner or an admin saves is agreed to by that. So is everything that
  was in use when FLUJO got this rule, or when the workspace became a team's.
- When a member uses the value at a new address, it waits. The owner sees on
  the page Apps or AI models, and in Settings, who wants to use which value, in which
  app and at which address, and answers once with yes or no. Until then the app
  or model says that the value waits.
- Another address of the same app asks again. A no can be changed in Settings.
- What a restore, an installation or an automation brings waits too, unless
  somebody who may see keys started it.
- A yes counts for everything that app is asked to do. When the app shows what
  it is given, for example in a note it writes, whoever uses the app can read
  the value there.
- Somebody who typed a value knows it, so it goes where they save it. When
  another person types a new one, those places wait for a yes.
- An app that is signed in stays signed in only at its address. At another one
  it asks for the sign-in again.

## Host access

Some things run programs on the server computer: local (stdio) MCP servers
outside the container, Claude Code, Codex and Antigravity as models, installing
from GitHub, the system screenshot, browsing server folders, git and updates.
Anyone who can do that can read every person's files. So only admins can, plus
people an admin trusted with **host access** in Settings. Everyone else uses MCP
servers in the isolated container profile or remote MCP servers. They still
choose among the workspace's project folders for a chat; adding a folder and
switching Git branches needs host access. So does Claude Code or Codex with full
access as a member of an AI team, and so do tests an AI team runs in a folder of
the computer.

An app that already runs is asked about too, at every use and for the person
the work is for. What that means depends on the app:

| App | Without host access |
|---|---|
| bash, browser, and the same apps of a linked machine | They stay visible but do nothing. A chat says so in one sentence, and the agent goes on without them |
| filesystem | Works in the files of this workspace and in the project of the chat, nowhere else. What Git keeps for itself there (`.git`) it reads and does not change |
| flujo | Works, with what the person may do in FLUJO |
| Programs an admin or somebody with host access added | The whole team can use them. Their page says so |

The files a chat changed follow the filesystem app: without host access their
differences, "Undo" and "Go back to here" are there for files in the project of
the chat and in the workspace. A file elsewhere is only named.

An admin can open bash, the browser or the filesystem for everybody in one
workspace: open the app and switch on "Let everybody here use it". Everybody
there can then read all files on that computer. Switching it off counts from the
next use. Nothing is open until an admin did that, also after an update. When
somebody without the right wanted to use such an app, the admins see it once on
the page Apps.

FLUJO later starts a saved local MCP server for other people too, also by
itself. So only the same people may add one or change what it starts: its
command, arguments, folder or environment. That also holds for copying one from
another workspace, restoring an older version and restoring a backup: a backup
restored by somebody without host access leaves the local MCP servers and their
program files as they are and brings back the rest. Passwords and keys brought
in from another FLUJO leave them out as well, and the page names them. Everybody who may edit the
workspace can still rename a local MCP server, turn it off, move it to a folder
or delete it.

An Antigravity model without an API key runs on the Google sign-in of the
server's Antigravity CLI, and Google does not allow sharing one person's
Antigravity access. So only the first admin, who turned on sign-in, may run
it, sign it in to Google or out again in AI models, and schedules, triggers and
Personas only in that admin's own workspace.
Everyone else, admins and trusted people too, adds a model with their own
Gemini API key, for example a copy of this one, and uses that. Models in a team
workspace are shared, so a key added to the shared model would be used by
everyone ([details](../features/models/antigravity-runtime.md#staying-within-googles-terms)).

## Scheduled work

Schedules and triggers (webhooks, watched files, events and so on) act for the
person who set them up: the last person who created or changed them. Moving one
to another folder does not count. Deleting an agent or app and choosing a
replacement for it counts as a change to every schedule and trigger that used
it, so they act for the person who deleted it from then on. They start programs on the server computer
or use an app that reaches the whole computer only when that person has host
access, whoever owns the workspace. "When files change" can watch the folders of
the workspace; any other folder needs host access, when it is saved and each
time it looks. Without it the automation pauses and says why. "Run now" acts for
the person who presses it, also when it has to wait: behind another run, until an
agent with memory is no longer busy, or until FLUJO has started again. Whose
sign-in at an AI is used does not change with that. The page of an automation
says for whom it runs.

Work that goes on by itself stays the work of the person who began it: a goal in
a chat, helpers, an AI team, a meeting, and what an agent with memory does
later because it was busy. A goal somebody else lets go on is theirs from then
on. So is an AI team once somebody else writes to it, gives it a task or changes
one of its members: it goes on where it was, with the rights of that person.

When several people write in one chat, each message works with the rights of the
person who wrote it. What you write while the agent works for somebody else
waits until that work is done, also with "Send now" and in a meeting. What an AI
team says waits in the same way, when the chat or the meeting works for somebody
else than the team. A waiting
message that somebody rewrites is theirs. An answer to a question the agent
asked, and a yes to a tool it wants to use, belong to that work: it goes on with
the rights of the person it was begun for, whoever answers.

Their automatic runs pause while that person may not run things in the
workspace any more (removed from the team, made a viewer, turned off). The list
of automations says so and names the person. They run again by themselves once
the person may, or after someone who may changes them; "Use my rights" on the
page of the automation does that without changing anything else. A webhook call,
an event or a changed file from that time is not lost: it waits and runs once.

A team's schedules and triggers from before FLUJO remembered who set them up go
on as they were, with the rights of the team's owners. The Automations page
asks for somebody to take them over: "Use my rights" makes them act for the
person who presses it.

What a Persona does without anybody asking acts for the workspace owner. When an admin turns an owner off, the
automatic runs in their workspace pause. They run again by themselves once the
owner is turned on again, also after a restart. A team workspace keeps running
while at least one owner or member is active.

## Manage people on the server

```sh
node bin/flujo.mjs users list
node bin/flujo.mjs users add ben [--admin] [--host-access] [--display-name "Ben"]
node bin/flujo.mjs users disable ben          # signs ben out everywhere
node bin/flujo.mjs users enable ben
node bin/flujo.mjs users reset-password anna  # a forgotten admin password
node bin/flujo.mjs users assign team-notes ben
node bin/flujo.mjs users off                  # back to a single-user FLUJO
node bin/flujo.mjs users on                   # on again with the same people
```

In Docker, write `docker compose exec flujo node scripts/accounts-cli.mjs`
instead of `node bin/flujo.mjs users`.

Use `--data <folder>` when FLUJO keeps its data somewhere else. The running
server notices every change at the next request; no restart is needed.

## Turn it off

**Settings → People → Turn off sign-in for several people**, or
`users off` on the server. Nothing is moved or deleted and everyone is signed
out. When other computers can open FLUJO, turning it off in Settings also closes
FLUJO for them, and FLUJO starts again by itself, so nobody is left outside.
Where the setting for other computers was given outside of FLUJO, change it there
first. FLUJO is a single-user installation again; the people and owners stay in
`<data>/accounts/accounts.json` for the next time.

## Keep the list of people

The list of people lies in `<data>/accounts/` and belongs into every copy you
make of FLUJO's data, next to `workspaces/`. When it is missing, nobody can
sign in until you put `accounts.json` back there, or make a new first person or
turn sign-in off with one of the lines below; chats, agents and files are all
still there.

```sh
npx flujo-ai users list                  # says where the list belongs
npx flujo-ai users init anna             # a new first person, who is an admin
npx flujo-ai users off                   # nobody signs in any more
# Docker: docker compose exec flujo node scripts/accounts-cli.mjs list
```

- FLUJO notes in `<data>/workspaces/.sign-in.json` that people sign in here.
  The note holds no names and no passwords.
- `accounts.json.bak` is the last good copy. FLUJO uses it by itself when
  `accounts.json` alone is missing or damaged.
- FLUJO looks again at every request. As soon as the list is back, people are
  signed in as before, without a restart.
- What is running goes on with the rights it had. After a restart without the
  list, everything that was at work stays as it is: chats, automations, AI
  teams and apps. It goes on by itself once the list is back.
- A new first person gets the first workspace. The other workspaces keep
  everything and wait for an owner: **Settings → People**, or
  `users assign <workspace> <name>`.
- The page offers the same choices when you open FLUJO on the computer it runs
  on. In Docker, use the terminal.

## Limits

- Multi-user mode keeps people apart inside FLUJO. It does not protect anyone
  from an admin, from people with host access, or from anyone who can log in
  to the server machine.
- A program app gets the rights of FLUJO on the computer. FLUJO decides who may
  use it, not what it does then. Add only programs the whole team may use.
- Everybody who may edit a workspace can change its agents, and an agent works
  with the rights of whoever starts it. Look at an agent somebody else changed
  before you start it with host access.
- Agents and AI models of a linked machine work there with the rights of that
  machine, not with those of the person who asks. An admin links machines.
- It is meant for one machine or a local network of colleagues. It is not made
  for public hosting for strangers.
- The remote voice device (`FLUJO_AVATAR_REMOTE_ORIGIN`) still signs in with
  the owner policy and does not work while multi-user mode is on.
- Only flows, models and MCP servers have the "someone else saved first" check
  and the change history; other things in a team workspace (chats, schedules,
  personas) save as before.
- The version check for models and MCP servers starts when you open their
  editor, not when the list was loaded.
