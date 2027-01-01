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
- **macOS** says it could not check the app. Open the security settings for this app, scroll down and allow it to open.
- **Linux, AppImage**: allow the file to run (`chmod +x flujo-desktop-linux-x86_64.AppImage`), then open it.

Only do this with a file from the links above. You can check where a file comes from with the GitHub command line tool:
`gh attestation verify <file> --repo mario-andreschak/FLUJO`.

The first start takes longer than later ones. In the background FLUJO then downloads the browser that its browser app
uses, once; **Apps** says so at the browser app until it is there. If the download did not work, FLUJO tries
again by itself, and an agent that needs the browser sooner waits for it.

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

The app works with the same data as your other FLUJO installs. If you used `flujo-setup.exe` or the
Linux/macOS script before, it opens the chats, agents and keys from that folder. Otherwise they are in `~/.flujo`, as with
`npx flujo-ai`.

On Linux and macOS, `~/.flujo` comes first when it already has a chat, an AI or an agent of yours, or when you chose
another folder there. You can choose another place under **Settings → Storage and backup**, "Folder for your data". If the app cannot tell where
FLUJO was installed, it asks you for the folder.

If FLUJO is already running with that data, the app shows the running one instead of starting a second. If a start takes
longer than usual, the app says so and lets you wait, try again or look at the log.

Removing the app keeps your data.

## Updates

On Windows, and with the AppImage, the app downloads a new release by itself and offers **Restart to update to `<version>`** in the
symbol's menu. On a Mac and with the `.deb` package it tells you about the new release and opens the download page.

## Good to know

- The app does not install Git, Python, uv or ripgrep, which some connected tools need. `flujo-setup.exe` and the
  Linux/macOS script do. You can use both; they share your data.
- On Ubuntu/Debian, the browser tool may need system libraries: with `.deb`, run
  `sudo "/opt/FLUJO Desktop/resources/node/bin/node" "/opt/FLUJO Desktop/resources/server/node_modules/flujo-ai/mcp-servers/browser/scripts/install-browser.mjs" --install-deps`
  (or `sudo npx patchright@1.66.1 install-deps chromium` when Node.js is installed).
- If port 4200 is taken by another program, the app uses the next free one. **Open in browser** in the menu always opens
  the right address.
- When something goes wrong, **Show log** in the menu opens the folder with the log files.

[Other ways to install](install.md) · [Start here](README.md)
