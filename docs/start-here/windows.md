# Windows installer details

**[Download flujo-setup.exe](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-setup.exe)**
from the [latest release](https://github.com/mario-andreschak/FLUJO/releases/latest),
or run the same installer from PowerShell:

```powershell
irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.ps1 | iex
```

Prefer an app with its own window and desktop icon? Take the [desktop app](desktop.md); it uses the same data.

Both install the ready-made FLUJO package (`flujo-ai` from npm). Nothing is
built on your computer. A versioned `flujo-setup.exe` installs its own release;
the PowerShell command installs the latest release. The installer also sets up
whatever is missing of Git, Node.js, Python, uv and ripgrep, which tool servers
need, and the Claude Code CLI used by the optional Claude Subscription provider.
Ollama is optional.

The installer needs Windows App Installer (`winget`) and access to GitHub, the
winget catalog, npm and Python package sources. It is not an offline package.

## Where things go

FLUJO is installed into `%LOCALAPPDATA%\FLUJO` unless you choose another folder:

- `app\` holds the program. Setup replaces it on every update.
- `versions\` holds a version FLUJO fetched itself, and the one before.
- Everything else in the folder is your data: `workspaces\` with flows,
  conversations, tool servers and keys, and `.env.local` with the settings from
  Settings → Running and limits → How FLUJO is started.

The `flujo` command (in `%LOCALAPPDATA%\FLUJO-cli`) starts FLUJO from any
folder and opens `http://localhost:4200`.

## Updating

FLUJO says when there is a newer version and [renews itself with one
click](new-versions.md). Setup is not needed for that. It works by hand too:

Run the newest `flujo-setup.exe` (or the PowerShell command) and choose the same
folder. Setup closes a running FLUJO, installs the new release into `app\` and
keeps your data. It never installs an older release over a newer one; to go
back, restore a backup into a new folder. While FLUJO has something that is not
saved yet, setup says what it is and waits for it.

FLUJO installed by an earlier setup (one that built FLUJO from source) is
switched over the same way, and its data stays where it is. Setup then removes
the old program files: the source code, Git's folder and the build output.
Files you added yourself stay where they are. If you changed program files, or
have commits or stashed work of your own there, setup leaves all old files in
place and FLUJO runs from the new `app\` folder; you can delete them yourself.

## Options for the PowerShell command

Set environment variables first to answer the questions in advance, for example:

```powershell
$env:FLUJO_DIR = "D:\Apps\FLUJO"; $env:FLUJO_START = "1"; irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.ps1 | iex
```

- `FLUJO_DIR`: the install folder.
- `FLUJO_VERSION`: `latest` (default) or an exact release such as `3.49.8`.
- `FLUJO_SHORTCUT`, `FLUJO_START`, `FLUJO_OLLAMA`, `FLUJO_SET_POLICY`: `1` or `0`.
- Corporate networks: see [proxy and certificates](proxy.md).

See [`scripts/install.ps1`](../../scripts/install.ps1) for all options. To run
unreleased code from a branch, [build from source](source.md) instead.

[Back to installation](install.md) · [Start here](README.md)
