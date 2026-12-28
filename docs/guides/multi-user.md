# Several people on one FLUJO

Several people can use one FLUJO with their own sign-in and private workspaces. Teams can share whole workspaces. Nothing changes until an administrator turns sign-in on.

## Turn on sign-in

Open **Settings → People and signing in**. Choose a sign-in name and a password of at least 15 characters, then choose **Turn on sign-in**.

You become the first administrator. Existing workspaces become yours, and this browser stays signed in. This also protects a FLUJO that only one person uses.

On a server where FLUJO was installed globally, the same first setup is available with:

```sh
flujo users init anna
```

Without a global installation, run `npx flujo-ai@latest users init anna`. In a source checkout, run `npm run users -- init anna`. The command asks for the password and does not put it in the command line.

## Let another computer open it

Sign-in must be on before FLUJO will open to another computer.

1. Open **Settings → Who can open FLUJO**.
2. Choose **Devices in this network** for people at home or in the office.
3. Choose **Start again** when FLUJO asks. The page returns by itself.
4. On the other computer, open this FLUJO's network address in a browser and sign in.

Everyone on that network can open the sign-in page, but only the people you add can enter. Windows may ask once about the firewall; allow FLUJO on private networks.

For access from elsewhere, choose **The internet** only after putting FLUJO behind a server with https. Without https, somebody on the way could read a password. A Docker installation also needs its Compose ports opened beyond `127.0.0.1`, as the setting explains.

## Add people and teams

Administrators add, rename, turn off, or remove people under **Settings → People and signing in**. A new person with no workspace gets one at first sign-in.

A team shares whole workspaces:

| Team role | What the person can do |
| --- | --- |
| Owner | Use, change, and run everything; manage the team; see stored keys; back up and restore. |
| Member | Use, change, and run agents, AI models, apps, chats, automations, and most settings. Saved keys work but stay hidden. |
| Viewer | Open every page and look. Buttons and fields that would change or run something are not offered. |

A team owner or administrator can create a workspace for the team. An administrator can also give an existing workspace to a team.

When somebody loses access, their next action stops and live views close. Text they were typing remains available to copy and is kept if access returns.

## When two people edit

The pages for agents, AI models, and apps show who else is there.

- If two people change different fields, both changes stay.
- If both change the same field, the last saved value counts.
- **Versions** shows earlier saved text and settings, who changed them, and when.
- Restoring a version keeps today's keys and passwords. Keys and passwords are never stored in version history.

There is no three-choice conflict window. The page saves the field changes and keeps earlier versions.

Deleting an agent or app from its page happens at once and offers **Undo**. The page does not ask for a replacement. Programs using the API may send a replacement plan when they need to change every use in one controlled operation.

## Private and shared work

A person sees their own workspaces and the team workspaces they belong to. Another person's private workspace looks as if it does not exist.

An administrator can see all workspaces and give one to a person or team. An administrator can also reset a forgotten password. Changing a password signs that person out on other devices.

A workspace may lock its saved keys with its own password. People can still read chats or open another workspace while those keys are locked. Work waiting for a key continues when somebody unlocks it.

## Automations and programs

An automation acts with the rights of the person who last created or changed it. **Run now** uses the rights of the person who presses it. If that person later may only look or leaves the team, automatic runs wait and continue when the rights return or another allowed person chooses **Use my rights**. A call or event that arrived while it waited is kept.

A program signs in with an API token from **Settings → People and signing in → Your API tokens**. It names a workspace with `?workspace=NAME` or the `x-flujo-workspace` header. When a person has several workspaces and the program names none, FLUJO returns `WORKSPACE_NOT_NAMED` and lists the choices.

Only administrators and people given host access may start programs on the server computer, browse its folders, change Git branches, or use a local subscription sign-in that belongs to that computer. Remote apps and isolated container apps remain available according to workspace rights.

## Turn sign-in off

Open **Settings → People and signing in** and choose **Turn off sign-in for several people**. If other computers can open FLUJO, it closes for them and starts again so nobody is left outside without a sign-in.

Nothing is deleted. People, teams, and workspace ownership remain for the next time sign-in is turned on.

Server commands are also available. These examples use the global command; replace `flujo` with `npx flujo-ai@latest` when it is not installed globally. In a source checkout, use `npm run users --` followed by the words after `users`.

```sh
flujo users list
flujo users add ben
flujo users disable ben
flujo users enable ben
flujo users reset-password anna
flujo users off
flujo users on
```

## Boundary

Sign-in keeps people apart inside FLUJO. It does not protect them from an administrator, a person with host access, or somebody who can sign in to the server computer. Use it for people you know on one computer or a private network, not as a public service for strangers.
