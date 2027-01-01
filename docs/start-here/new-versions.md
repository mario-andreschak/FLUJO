# Newer versions of FLUJO

FLUJO looks once a day whether there is a newer version. When there is one, a line on the start page and in
**Settings → General → Updates** says so:

> FLUJO 3.52.0 is there. **What is new** · **Renew now** · **Later**

- **What is new** shows what the versions since yours change for you. Where none of them says it in plain words, it opens
  their pages on GitHub.
- **Later** keeps quiet for a week, or until the next version.
- **Renew now** does the rest. You can go on working while the new version is fetched, and **Stop** ends that. FLUJO then
  starts again by itself, chats that are working [go on afterwards](../architecture/goes-on-by-itself.md) (unless you
  turned that off under Settings, Running and limits), and the page comes back where you were. A page in which you typed something that is not saved yet
  stays as it is and says that another version runs now, so you decide when to load it again. If something is not saved yet
  because the disk is full, the line says so, and FLUJO starts the new version once there is room.

## How renewing works

| Installation | "Renew now" | By hand |
| --- | --- | --- |
| `npx flujo-ai` | Yes. From then on `npx flujo-ai` starts the new version too | `npx flujo-ai@latest` |
| `npm install -g flujo-ai` | Yes, without administrator rights | `npm install -g flujo-ai@latest` |
| Windows setup | Yes | Run the newest [`flujo-setup.exe`](windows.md) |
| Git copy, also from the Linux and macOS script | Yes, when it runs with `flujo` or `npm start`. Your files and your branch stay as they are | `git pull --ff-only; npm ci; npm run build` |
| [Desktop app](desktop.md) | Windows and AppImage renew themselves; macOS and `.deb` open the download page | Download the newest file from [desktop.md](desktop.md) |
| [Docker](docker.md), ready image | No; the page shows the command to copy | `docker compose pull; docker compose up --detach` |
| [Docker](docker.md), built yourself | No; the page shows the command to copy | `git pull --ff-only; docker compose up --build --detach` |
| Machines | Their own page updates a machine FLUJO made | |

On Windows, close FLUJO before you run `npm install -g flujo-ai@latest`; npm cannot replace an open program and reports `EBUSY`. **Renew now** inside FLUJO does not need you to close it first.

A new version never replaces the files of the running one. It is put beside them, into the folder `versions` of your FLUJO
data, and FLUJO starts it only once it is complete. If something goes wrong (no internet, a full disk, the computer goes
off in the middle, the new version does not start), your version runs on or starts again, and one sentence says why.

A Git copy with changed files or commits of its own, for example a fork you work in, is never renewed by a click, because
only you know how to bring the two together. It shows the command.

## A version you install yourself

What you install yourself counts from then on, also an older version: `npm install -g`, the Windows setup, a new build of
your Git copy, or `npx` with a version in it, like `npx flujo-ai@3.51.4`. The version that ran until then can be started
again, as described below. A plain `npx flujo-ai` goes on with the version you chose in FLUJO, until npm has a newer one
than you ever had. The first line in the terminal says which version starts.

## Back to the version before

The version before is kept until the next renewal: **Settings → General → Updates → Start … again**. Your data stays
where it is, and FLUJO does not offer the version you left again. If something replaced the files of that version, as npx
does when it starts, FLUJO fetches them again.

Agents, chats and keys are read by the version before as well. What only the newer version knows can be missing there until
you renew again; its [release notes](https://github.com/mario-andreschak/FLUJO/releases) say so. To be able to go back to
how your agents, chats, automations and settings are now, make a backup first: **Settings → Storage and backup → Make a
backup**. Bringing it back puts them together with what you have by then; keys, passwords and the files of apps are not in
it and stay as they are on this computer.

If a version chosen in FLUJO does not start at all, install the newest FLUJO yourself, or delete the file
`versions/start.json` in your FLUJO data (`~/.flujo`, or the install folder of the Windows setup). FLUJO then starts the
version you installed. No data is lost.

## What is asked, and how to turn it off

FLUJO asks the npm registry for the newest version of `flujo-ai` and GitHub for the notes of its releases; a Git copy asks
GitHub for the newest commits. Nothing about you or your installation is sent with it. An npm registry, proxy or
certificate you have set up for npm is used ([company networks](proxy.md)).

- For one FLUJO: **Settings → General → Updates → Say when there is a new version**. Off means FLUJO asks nobody.
- For whoever looks after the server: start FLUJO with `NO_UPDATE_NOTIFIER=1`. The settings then say so.

[Install](install.md) · [Privacy and costs](privacy.md) · [Start here](README.md)
