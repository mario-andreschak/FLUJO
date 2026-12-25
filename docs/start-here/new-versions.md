# Newer versions of FLUJO

FLUJO looks once a day whether there is a newer version. When there is one, a line on the start page and in
**Settings → General → Updates** says so:

> FLUJO 3.52.0 is there. **What is new** · **Renew now** · **Later**

- **What is new** shows the changes of every version since yours.
- **Later** keeps quiet for a week, or until the next version.
- **Renew now** does the rest. You can go on working while the new version is fetched. FLUJO then starts again by itself,
  and the page comes back where you were.

## How renewing works

| Installation | "Renew now" | By hand |
| --- | --- | --- |
| `npx flujo-ai` | Yes. From then on `npx flujo-ai` starts the new version too | `npx flujo-ai@latest` |
| `npm install -g flujo-ai` | Yes, without administrator rights | `npm install -g flujo-ai@latest` |
| Windows setup | Yes | Run the newest [`flujo-setup.exe`](windows.md) |
| Git copy, also from the Linux and macOS script | Yes, when it runs with `flujo` or `npm start`. Your files and your branch stay as they are | `git pull --ff-only && npm ci && npm run build` |
| [Desktop app](desktop.md) | The app renews itself | |
| [Docker](docker.md) | No; the page shows the command to copy | `git pull --ff-only && docker compose up --build --detach` |
| Machines of the Fleet | Their own page updates a machine FLUJO made | |

A new version never replaces the files of the running one. It is put beside them, into the folder `versions` of your FLUJO
data, and FLUJO starts it only once it is complete. If something goes wrong (no internet, a full disk, the computer goes
off in the middle, the new version does not start), your version runs on or starts again, and one sentence says why.

A Git copy with changes or commits of its own is never renewed by a click, because only you know how to bring the two
together. It shows the command.

## Back to the version before

The version before is kept until the next renewal: **Settings → General → Updates → Start … again**. Your data stays
where it is, and FLUJO does not offer the version you left again. If something replaced the files of that version, as npx
does when it starts, FLUJO fetches them again.

Agents, chats and keys are read by the version before as well. What only the newer version knows can be missing there until
you renew again; its [release notes](https://github.com/mario-andreschak/FLUJO/releases) say so. To be able to return to
exactly what you had, make a backup first: **Settings → Storage and backup → Make a backup**.

If FLUJO does not start at all, delete the file `versions/start.json` in your FLUJO data (`~/.flujo`, or the install folder
of the Windows setup). FLUJO then starts the version you installed. No data is lost.

## What is asked, and how to turn it off

FLUJO asks the npm registry for the newest version of `flujo-ai` and GitHub for the notes of its releases; a Git copy asks
GitHub for the newest commits. Nothing about you or your installation is sent with it. An npm registry, proxy or
certificate you have set up for npm is used ([company networks](proxy.md)).

- For one FLUJO: **Settings → General → Updates → Say when there is a new version**. Off means FLUJO asks nobody.
- For whoever looks after the server: start FLUJO with `NO_UPDATE_NOTIFIER=1`. The settings then say that new versions are
  taken care of here.

[Install](install.md) · [Privacy and costs](privacy.md) · [Start here](README.md)
