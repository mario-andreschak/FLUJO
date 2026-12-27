# Uninstall FLUJO on Windows

The [desktop app](desktop.md) is removed in **Settings → Apps → FLUJO Desktop**; your data stays. The rest of this page
is about FLUJO installed with `flujo-setup.exe` or the PowerShell command.

To remove FLUJO, run the uninstaller:

```powershell
irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/uninstall.ps1 | iex
```

It asks, per prerequisite (Git, Node.js, Python, uv, ripgrep, and optional Ollama), whether
to remove it — defaulting to **yes** for ones FLUJO installed and **no** for ones
that were already on your system — then removes the `flujo` command and the FLUJO
folder. If another program still uses a file there, it names the folder, waits, and tries again when you press Enter.
These ownership decisions come from
`%LOCALAPPDATA%\FLUJO-cli\install-manifest.json`; without a readable manifest,
all detected prerequisites default to **keep**. The graphical bootstrapper is
intentionally not registered in Windows Apps, so this direct PowerShell command
is the supported uninstall entry point.

> ⚠️ **This permanently deletes your data.** The install folder holds the program
> (`app\`, `versions\`) and all workspace data—including flows, encrypted API keys, MCP server
> configs, chat history, user files and runtime artifacts—below
> `workspaces\<workspace>\`. Both are removed with the folder. Use FLUJO's
> built-in backup/export first if you want to keep it.

Installs created before this feature have no manifest; the uninstaller then defaults every
prerequisite to **keep** (it can't tell which FLUJO installed). Re-running the installer
once writes the manifest for future uninstalls. See
[`scripts/uninstall.ps1`](../../scripts/uninstall.ps1) for details.

[Back to installation](install.md) · [Start here](README.md)
