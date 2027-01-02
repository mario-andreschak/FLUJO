# Several people on one FLUJO

Several people can use one FLUJO with their own sign-in and private workspaces. Teams can share whole workspaces. Nothing changes until an administrator turns sign-in on.

## Turn on sign-in

Open **Settings → People → People and signing in**. Choose a sign-in name and a password of at least 15 characters, then choose **Turn on sign-in**.

You become the first administrator. Existing workspaces become yours, and this browser stays signed in. This also protects a FLUJO that only one person uses.

On a server where FLUJO was installed globally, the same first setup is available with:

```sh
flujo users init anna
```

Without a global installation, run `npx flujo-ai@latest users init anna`. In a source checkout, run `npm run users -- init anna`. In Docker, run `docker compose exec flujo node scripts/accounts-cli.mjs init anna`. The command asks for the password and does not put it in the command line.

## Let another computer open it

Sign-in must be on before FLUJO will open to another computer.

1. Open **Settings → Privacy and access → Who can open FLUJO**.
2. Choose **Devices in this network** for people at home or in the office.
3. Choose **Start FLUJO again now** when FLUJO asks. The page returns by itself.
4. On the other computer, open this FLUJO's network address in a browser and sign in.

Everyone on that network can open the sign-in page, but only the people you add can enter. Windows may ask once about the firewall; allow FLUJO on private networks.

For access from elsewhere, choose **The internet** only after putting FLUJO behind a server with https. Without https, somebody on the way could read a password. A Docker installation also needs its Compose ports opened beyond `127.0.0.1`, as the setting explains.

## Add people and teams

Administrators add, rename, turn off, or remove people under **Settings → People → People and signing in**. A new person with no workspace gets one at first sign-in.

A team shares whole workspaces:

| Team role | What the person can do |
| --- | --- |
| Owner | Use, change, and run everything; manage the team; see stored keys; back up and restore. |
| Member | Use, change, and run agents, AI models, apps, chats, automations, and most settings. Saved keys work at the places an owner agreed to, but stay hidden. |
| Viewer | Open every page and look. Buttons and fields that would change or run something are not offered. |

A team owner or administrator can create a workspace for the team. An administrator can also give an existing workspace to a team.

When somebody loses access, their next action stops and live views close. Text they were typing remains available to copy and is kept if access returns.

## Shared values in a team

A secret shared value (**Settings → Running and limits → Values apps share**) goes only to places that an owner of the team or an administrator agreed to: the address of an app, an AI model, or an outside agent, or the program that gets the value as a setting.

- What an owner or an administrator saves counts as agreed. So does everything that was in use before FLUJO had this rule, or before the workspace became a team's.
- When a member uses the value at a new address, it waits. An owner sees on **Apps** or **AI models**, and in **Settings**, who wants to use which value, in which app, and at which address, and answers once with yes or no.
- Another address of the same app asks again. A no can be changed in **Settings**.
- What a restore, an installation, or an automation brings waits too, unless somebody who may see keys started it.
- A yes counts for everything that app is asked to do. When the app shows what it is given, for example in a note it writes, whoever uses the app can read the value there.
- Somebody who typed a value knows it, so it goes where they save it. When another person types a new one, those places wait for a yes.
- An app that is signed in stays signed in only at its address. At another one it asks for the sign-in again.

## Who may use the computer FLUJO runs on

Some things run programs on the computer FLUJO runs on, or read its files. Whoever can do that can read every person's files. So only administrators, and people for whom an administrator chose **Let them use the computer FLUJO runs on** under **Settings → People → People and signing in**, may:

- add an app that is a program on this computer, or change what it starts: its command, arguments, folder, or environment. Copying one from another workspace, bringing back an earlier version, and restoring a backup count as well.
- use a sign-in to Claude Code, Codex, or Antigravity that belongs to the computer
- install from GitHub, look at the screen, browse the folders of the computer, add a project folder, change Git branches, and update FLUJO
- let Claude Code or Codex work with full access as a member of an AI team, and let a team run tests in a folder of the computer

Everybody else uses remote apps and apps in an isolated container, and chooses among the project folders the workspace has.

An app that already runs is asked about too, at every use and for the person the work is for:

| App | For somebody who may not use the computer |
| --- | --- |
| Commands and Browser, also those of a linked machine | They stay visible but do nothing. A chat says so in one sentence, and the agent goes on without them. |
| Files | Works in the files of this workspace and in the project of the chat, nowhere else. What Git keeps for itself there (`.git`) it reads and does not change. |
| FLUJO itself | Works, with what the person may do in FLUJO. |
| Programs that somebody added who may use the computer | The whole team can use them. Their page says so. |

The files a chat changed follow the same rule. For somebody who may not use the computer, their differences, **Undo**, and **Go back to here** are there for files in the project of the chat and in the workspace. A file elsewhere is only named.

An administrator can open Commands, Browser, or Files for everybody in one workspace: open the app and switch on **Let everybody here use it**. Everybody there can then read all files of that computer. Switching it off counts from the next use. Nothing is open until an administrator did that, also after an update. When somebody without the right wanted to use such an app, the administrators see it once on **Apps**.

Everybody who may edit the workspace can still rename a program app, turn it off, move it to a folder, or delete it. A backup restored by somebody who may not use the computer leaves program apps and their files as they are and brings back the rest. Passwords and keys brought in from another FLUJO leave them out as well, and the page names them.

## When two people edit

The pages for agents, AI models, and apps show who else is there.

- If two people change different fields, both changes stay.
- If both change the same field, the last saved value counts.
- **Versions** (on agents) and **Who changed what** (on AI models and apps) show earlier saved text and settings, who changed them, and when.
- Restoring a version keeps today's keys and passwords, except when an earlier AI model version used another address or provider (then enter the key again). Keys and passwords are never stored in version history.

There is no three-choice conflict window. The page saves the field changes and keeps earlier versions.

Deleting an agent or app from its page happens at once and offers **Undo**. The page does not ask for a replacement. Programs using the API may send a replacement plan when they need to change every use in one controlled operation.

## Private and shared work

A person sees their own workspaces and the team workspaces they belong to. Another person's private workspace looks as if it does not exist.

An administrator can see all workspaces and give one to a person or team. An administrator can also reset a forgotten password. Changing a password signs that person out on other devices.

A workspace may lock its saved keys with its own password. People can still read chats or open another workspace while those keys are locked. Work waiting for a key continues when somebody unlocks it.

What an agent with memory does without anybody asking counts as the work of the workspace's owner. When an administrator turns an owner off, the automatic work in that workspace pauses, and goes on by itself once the owner is turned on again. A team workspace goes on as long as one owner or member is active.

## Whose rights work uses

- Each message in a chat works with the rights of the person who wrote it. What you write while the agent works for somebody else waits until that work is done, also with **Send now** and in a meeting. What an AI team says waits in the same way when the chat or the meeting works for somebody else.
- A waiting message that somebody rewrites is theirs. An answer to a question the agent asked, and a yes to a tool it wants to use, belong to that work: it goes on with the rights of the person it was begun for, whoever answers.
- Work that goes on by itself stays the work of the person who began it: a goal in a chat, helpers, an AI team, a meeting, and what an agent with memory does later because it was busy.
- A goal that somebody else lets go on is theirs from then on. So is an AI team once somebody else writes to it, gives it a task, or changes one of its members: it goes on where it was, with the rights of that person.

## Automations and programs

An automation acts with the rights of the person who last created or changed it. Moving it to another folder does not count. When somebody deletes an agent or app and chooses a replacement, the automations that used it act for that person from then on. **Run now** uses the rights of the person who presses it, also when the run has to wait. The page of an automation says for whom it runs. If that person later may only look or leaves the team, automatic runs wait and continue when the rights return or another allowed person chooses **Use my rights**. A call or event that arrived while it waited is kept.

A program signs in with an API token from **Settings → People → People and signing in → Your API tokens**. You choose what it may do. **Use agents, AI models and apps** is enough for Claude Desktop, Cursor and most scripts: the program talks to your agents and AI models and uses the apps you opened under **Others may use it**. By itself it can neither change FLUJO nor read your chats; an agent it talks to still does what you allowed that agent. **Everything you may do** also opens your chats, your saved keys, and changes to agents, apps and automations.

A program names a workspace with `?workspace=NAME` or the `x-flujo-workspace` header. When a person has several workspaces and the program names none, FLUJO returns `WORKSPACE_NOT_NAMED` and lists the choices.

An automation starts programs on the computer, or uses an app that reaches the whole computer, only when that person [may use the computer](#who-may-use-the-computer-flujo-runs-on), whoever owns the workspace. **When files change** can watch the folders of the workspace; any other folder needs the same right, when it is saved and each time it looks. Without it the automation pauses and says why.

## Turn sign-in off

Open **Settings → People → People and signing in** and choose **Turn off sign-in for several people**. If other computers can open FLUJO, it closes for them and starts again so nobody is left outside without a sign-in. To turn it on again, use the same place: the name and password you type there count, also when that name was on the list before. Everybody else signs in as before.

Nothing is deleted. People, teams, and workspace ownership remain for the next time sign-in is turned on.

Server commands are also available. These examples use the global command; replace `flujo` with `npx flujo-ai@latest` when it is not installed globally. In a source checkout, use `npm run users --` followed by the words after `users`; in Docker, use `docker compose exec flujo node scripts/accounts-cli.mjs` in the same way. The running FLUJO notices every change at the next request.

```sh
flujo users list
flujo users add ben
flujo users disable ben
flujo users enable ben
flujo users reset-password anna
flujo users off
flujo users on
```

## Keep the list of people

The list of people lies in the folder `accounts` of FLUJO's data, next to `workspaces`, and belongs into every copy you make of that data. When it is missing, nobody can sign in. Chats, agents, and files are all still there. FLUJO goes on as soon as one of these is done:

- Put `accounts.json` back into that folder. People are signed in as before, without a restart.
- Make a new first person, who becomes an administrator, or turn sign-in off:

```sh
flujo users list
flujo users init anna
flujo users off
```

The first line says where the list belongs. The page offers the same choices when you open FLUJO on the computer it runs on. In Docker, use the terminal.

- FLUJO notes in `workspaces/.sign-in.json` that people sign in here. The note holds no names and no passwords.
- `accounts.json.bak` is the last good copy. FLUJO uses it by itself when `accounts.json` alone is missing or damaged.
- What is running goes on with the rights it had. After a restart without the list, everything that was at work stays as it is: chats, automations, AI teams, and apps. It goes on by itself once the list is back.
- A new first person gets the first workspace. The other workspaces keep everything and wait for an owner: **Settings → People → People and signing in**, or `flujo users assign <workspace> <name>`.

## Boundary

Sign-in keeps people apart inside FLUJO. It does not protect them from an administrator, a person who may use the computer FLUJO runs on, or somebody who can sign in to that computer. Use it for people you know on one computer or a private network, not as a public service for strangers.

- A program app gets the rights of FLUJO on the computer. FLUJO decides who may use it, not what it does then. Add only programs the whole team may use.
- Everybody who may edit a workspace can change its agents, and an agent works with the rights of whoever starts it. If you may use the computer, look at an agent somebody else changed before you start it.
- Agents and AI models of a linked machine work there with the rights of that machine, not with those of the person who asks. An administrator links machines.
