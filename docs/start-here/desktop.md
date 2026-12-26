# The desktop app

FLUJO in a window of its own, with a desktop icon and a symbol next to the clock. Nothing else is needed: Node.js and
FLUJO come with it.

| Your computer | Download |
| --- | --- |
| Windows 10 or 11 | [flujo-desktop-setup.exe](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-setup.exe) |
| Mac with Apple chip (M1 and later) | [flujo-desktop-mac-arm64.dmg](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-mac-arm64.dmg) |
| Mac with Intel processor | [flujo-desktop-mac-x64.dmg](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-mac-x64.dmg) |
| Ubuntu, Debian and relatives | [flujo-desktop-linux-amd64.deb](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-linux-amd64.deb) |
| Other Linux | [flujo-desktop-linux-x86_64.AppImage](https://github.com/mario-andreschak/FLUJO/releases/latest/download/flujo-desktop-linux-x86_64.AppImage) |

The download is 500 to 600 MB, because the programs that connect Claude and Codex subscriptions are in it. Installing can
take a few minutes.

Right after a new release, a link may still give you the app of the release before. It updates itself or tells you about
the new one.

## The first start

The app is not signed by Microsoft or Apple yet, so your computer asks once whether you trust it:

- **Windows** says "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS** says it could not check the app. Open **System Settings → Privacy & Security**, scroll down and choose
  **Open Anyway**.
- **Linux, AppImage**: allow the file to run (`chmod +x flujo-desktop-linux-x86_64.AppImage`), then open it.

Only do this with a file from the links above. You can check where a file comes from with the GitHub command line tool:
`gh attestation verify <file> --repo mario-andreschak/FLUJO`.

The first start takes longer than later ones. In the background the app then downloads the browser that FLUJO's browser
tool uses (about 150 MB, once). If that download did not finish, or the browser was removed later, the browser tool
downloads it the next time it is used, and the app checks for it again at its next start.

## Closing and quitting

Closing the window leaves FLUJO running, so chats and automations go on. Click the symbol next to the clock to get the
window back; on a Mac it is in the menu bar at the top. In its menu you can:

- open FLUJO in your browser as well
- let FLUJO start when you sign in (Windows and macOS)
- choose that closing the window also stops FLUJO
- check for updates
- quit FLUJO

If something could not be saved, for example because the disk is full, FLUJO says what it is before it closes. **Wait** closes
it by itself once there is room, **Try again** saves right now, and **Close anyway** gives up what is not saved. An update
waits the same way, and so does a newer setup that you start by hand while FLUJO runs. When the computer shuts down, FLUJO saves what it can and never holds it up.

## Your data

The app works with the same data as your other FLUJO installs. If you used `flujo-setup.exe` before, it opens the chats,
agents and keys from that folder. Otherwise they are in `~/.flujo`, as with `npx flujo-ai`. If FLUJO is already running
with that data, the app shows the running one instead of starting a second.

Removing the app keeps your data.

## Updates

On Windows, and with the AppImage, the app downloads a new release by itself and offers **Restart to update** in the
symbol's menu. On a Mac and with the `.deb` package it tells you about the new release and opens the download page.

## Good to know

- The app does not install Git, Python, uv or ripgrep, which some connected tools need. `flujo-setup.exe` and the
  Linux/macOS script do. You can use both; they share your data.
- On Linux, the browser tool may need system libraries:
  `npx patchright install-deps chromium`.
- If port 4200 is taken by another program, the app uses the next free one. **Open in browser** in the menu always opens
  the right address.
- When something goes wrong, **Show log** in the menu opens the folder with the log files.

[Other ways to install](install.md) · [Start here](README.md)
