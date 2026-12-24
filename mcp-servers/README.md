# Standalone FLUJO MCP servers

This workspace contains the stdio MCP processes managed by FLUJO:

All four public packages require Node.js `^22.23.4 || ^24.22.1`, matching the
app's [runtime compatibility policy](../docs/operations/windows-native-runtime-profile.md).
Use a current patched 22.x or 24.x release. The binary checks its runtime before
dependency initialization; standalone builds embed the same preflight files.

| Package | Executable | Purpose |
| --- | --- | --- |
| `@mario.andreschak/mcp-flujo` | `flujo-mcp-flujo` | FLUJO application tools and run resources, delegated to the running backend through the localhost control API. |
| `@mario.andreschak/mcp-filesystem` | `flujo-mcp-filesystem` | Confined filesystem tools, MCP Apps HTML resources, and the bounded touched-file resource registry. |
| `@mario.andreschak/mcp-bash` | `flujo-mcp-bash` | Cross-platform foreground/background shell execution plus a PTY-backed MCP Apps terminal with process-tree cleanup. |
| `@mario.andreschak/mcp-browser` | `flujo-mcp-browser` | Isolated server-side Patchright browser automation with an MCP Apps browser view. |

Each package builds to `dist/index.js`, uses `StdioServerTransport`, and reserves stdout for MCP protocol frames. Diagnostics are written to stderr. FLUJO persists portable `npx --no-install <executable>` configurations and resolves them from the runtime-only `FLUJO_APP_ROOT`; no checkout or install path is stored in user data. Connection, restart, roots notifications, and shutdown use the same client lifecycle as external MCP servers.

## Development

From the repository root:

```text
npm install
npm run build:mcp
npm run typecheck:mcp
npm test -- --runInBand __tests__/mcp/stdioServers.test.ts
```

A package can also be launched directly after building:

```text
node mcp-servers/filesystem/dist/index.js
node mcp-servers/bash/dist/index.js
node mcp-servers/browser/dist/index.js
```

`mcp-flujo` is independently executable and uses `FLUJO_BASE_URL` to reach the running FLUJO instance. When the variable is absent it defaults to `http://127.0.0.1:4200`; FLUJO gives its bundled servers the address it runs on at every launch, so a changed port needs no edit. An address on this computer saved in a bundled server's settings counts as FLUJO's own and is replaced; any other address you enter there is kept.

### Experimental Skills forwarding

`mcp-flujo` advertises the draft `io.modelcontextprotocol/skills` extension and implements the frozen revision `SEP-2640@a3e147ca2710f68214247aecc729731ee1ae8d03`. It aggregates only downstream servers with `enableMcpSkills: true`, follows bounded pagination, and rewrites entries to server-qualified `skill+flujo://` URIs so equal source URIs on two servers cannot collide. Resource reads return only content that passes FLUJO's declared size and SHA-256 verification. Discovery is not approval, and the standalone process holds no mutable approval state. See `docs/features/mcp-skills.md`.

## Filesystem server

Filesystem tool calls and tracked-file resource reads check both the logical
configured roots and their resolved filesystem destinations. A symlink or
junction into an unapproved directory is rejected, including when a new file's
parent is missing. `FLUJO_FS_ROOTS` remains an independent ceiling over client
roots. Links into another explicitly allowed root remain usable, and move/delete
retain their behavior on the link itself. These checks run before each operation;
they do not provide atomic isolation from concurrent host directory/link
replacement. Directory listings report links as `other` without following their
targets to obtain a size.

The filesystem `search` tool keeps one small cross-platform interface for name
and literal content matching. Directory traversal uses Node `Dirent` metadata to
avoid a separate stat for every normal entry. Content search uses `ripgrep` when
`rg` is available on `PATH`; normal FLUJO installers and the Docker image install
it. Standalone package consumers without ripgrep transparently use a bounded,
streaming Node fallback with the same result shape and binary/size guards.

## Release synchronization

`flujo-ai`, `@mario.andreschak/mcp-flujo`, `@mario.andreschak/mcp-filesystem`, `@mario.andreschak/mcp-bash`, and `@mario.andreschak/mcp-browser` always share one version. `npm version` runs `scripts/sync-version.mjs`, which updates the package manifests, the exact production dependency pins, and the lockfile. `npm run release` builds and validates all packed binaries, publishes the four MCP packages first, publishes `flujo-ai` last, and only then pushes the release commit/tag. Do not publish one package independently.

`npm run validate:mcp-release` rejects version drift, non-exact root pins, missing executable output, or an npm tarball that omits a required manifest/binary. The Docker publishing workflow runs the same validation before building the image.

## Browser server

The browser server is on by default. **Connected apps > On this computer** says whether every agent may use it or FLUJO asks first; when an agent needs it while the app is turned off, FLUJO asks in the chat. Its shipped record enables MCP Apps so the browser view is immediately available; disabling the server still blocks both app resource access and tool calls. The browser package's npm `install` lifecycle uses `scripts/install-browser.mjs` to download the Patchright-version-matched managed Chromium. Standalone package installs still provision it automatically. The FLUJO installers defer only this lifecycle during `npm ci`, then run it as the explicit, diagnosable `patchright-chromium` stage; all other dependency lifecycle scripts remain enabled. The Docker image also installs the required Linux libraries and uses a shared browser cache readable by its unprivileged runtime user. Installations that deliberately suppress npm lifecycle scripts with `--ignore-scripts` must run `npx --no-install patchright install chromium` themselves after dependencies exist.

Browser provisioning classifies TLS trust, proxy authentication, DNS, timeout, OS-dependency, and filesystem failures while preserving the nonzero exit code. Diagnostics redact common credentials/tokens, and both installers provide a sanitized log path. After fixing the network or trust configuration, retry only the browser stage from the FLUJO directory with `node mcp-servers/browser/scripts/install-browser.mjs`. Patchright supports current Windows, macOS, and Linux platforms covered by its Chromium distribution; failures to launch are returned as a stable `BROWSER_UNAVAILABLE` MCP error.

The default `FLUJO_BROWSER_MODE=sandbox` gives every session a new incognito context inside a lazily launched, shared managed Chromium process. Downloads are rejected, and service workers are blocked unless `FLUJO_BROWSER_ALLOW_SERVICE_WORKERS=1` is set. `FLUJO_BROWSER_MODE=trusted` instead launches installed Chrome headed by default through `launchPersistentContext`, using a dedicated profile under `<FLUJO_DATA_DIR>/browser-profile/trusted` (or `FLUJO_BROWSER_PROFILE_DIR`). Trusted session tabs share cookies and storage, service workers default to allowed, and `browser_close` closes only the tab while retaining profile state. FLUJO never attaches to or mutates the user's ordinary Chrome profile.

The full `chromium` channel is preferred over the reduced headless shell in sandbox mode so compositing, animation, and video decode behave like a real browser. Trusted mode prefers the installed `chrome` channel and falls back to the managed full Chromium build when Chrome is unavailable. Locale and timezone default to the host and can be pinned coherently. Each screenshot remains in the MCP payload and is also written to a bounded per-session `viewport.png` or `full-page.png`; the tool result always reports that artifact's absolute host path. Patchright's temporary/download root lives under an isolated OS temp directory that is removed at shutdown. Sessions are bounded, expire when idle, close on cancellation, and can be explicitly discarded with `browser_close`.

Extensions belong only to the dedicated trusted profile. A user can install ordinary extensions manually in its headed Chrome window; FLUJO never reads or copies the personal Chrome profile. `browser_extensions` lists profile-installed extensions, explicitly configured unpacked directories, and active extension targets without returning extension settings. Operators may allowlist unpacked directories with `FLUJO_BROWSER_EXTENSION_DIRS`; every entry must be an absolute directory with a valid manifest. Current Google Chrome/Edge releases removed command-line side-loading, so this explicit unpacked mode requires `FLUJO_BROWSER_CHANNEL=chromium` as documented by [Playwright](https://playwright.dev/docs/chrome-extensions) and [Chrome for Developers](https://developer.chrome.com/blog/extension-news-june-2025#removing-flag).

`sessionId` is optional on every browser tool. When omitted, the server targets the most recently used live session. `browser_open` creates a new random session only when no live session exists; supplying an explicit id remains the way to select, reuse, or create a particular session.

Navigation is open by default for HTTP(S), localhost/private networks, bare hostnames, and local file paths. This is an operator-run inspection browser, so ordinary pages and subresources do not encounter an SSRF allowlist. URL credentials and executable schemes remain rejected. Security-sensitive hosted deployments can set `FLUJO_BROWSER_RESTRICT_NAVIGATION=1` to re-enable the exact-origin/private-host policy controlled by `FLUJO_BROWSER_ALLOWED_ORIGINS` and `FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS`. In that mode `FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS=0` blocks private addresses in every written form, including IPv4 addresses inside IPv6 ones, and local files; an origin list also blocks local files.

`browser_diagnostics` reports the configured and actual mode/channel, headless and profile state, locale/timezone, service-worker policy, and the active page's browser fingerprint. Tool errors include a `category` (`policy`, `runtime`, `input`, or `cancelled`), and successful navigations expose destination-site/WAF challenge detection separately from FLUJO's request-policy counters.

### Deterministic capture and recording (#366)

`browser_capture_page`, `browser_capture_region`, and `browser_capture_element_metrics` use one compact `source` parameter that accepts a remote URL, localhost address, bare hostname, local path, file URL, or inline HTML. Omit `source` to capture the active session. Presets such as `720p`, `1080p`, and `4k` and `WIDTHxHEIGHT` strings are normalized rather than rejected; capture retries safe lower resolutions after rendering failures and reports `requestedResolution`, `effectiveResolution`, `warnings`, and failed `attempts`. Legacy `url`/`html`/`filePath`/`width`/`height` calls remain accepted.

An `outputPath` for screenshots and recordings must lie inside the FLUJO data directory or the matching artifact folder, and may not leave it through a link. A file that already exists there is replaced once the new one is complete.

`browser_record_start` returns a drivable session immediately, including when `durationMs` requests auto-stop. It may load `source` before returning; completed auto-stop artifacts remain retrievable through either `browser_record_stop` or `browser_record_status`. `durationMs` is honoured as given: there is no fixed time limit, only free disk space, which the start result reports as `maxDurationMs`. Stopping keeps the page open (pass `closeSession: true` to close it), and `browser_record_start` with that `sessionId` records the next part on the same page. Passing the `sessionId` of a `browser_open` session records that page as it is, without reloading it; its size is fixed while it records and comes back afterwards. Recording sizes are normalized to safe even dimensions (1920×1080 by default) and context creation retries 1080p/720p/480p/360p fallbacks before reporting a failure. The stop path tries both Patchright's normal save and Chromium's raw file, preserves detailed warnings, and returns small videos as embedded MCP media so FLUJO can auto-capture them. If `ffmpeg` (`FLUJO_FFMPEG_PATH` or `PATH`) is available, audio/video are muxed and requested MP4/MOV/WebM output conversions are honored; otherwise the original artifacts remain usable.

This is deliberately separate from `system_screenshot` (below): browser capture renders *a page*, while `system_screenshot` captures *the host desktop*, including unrelated windows. Use browser capture to verify rendered HTML.

### Live view

The MCP App at `ui://browser/view` is a thin shell that performs the MCP handshake, opens the session, and then frames the browser UI served by a loopback gateway the server starts itself — the same pattern the VS Code MCP App uses to embed OpenVSCode. Because that UI runs on a real HTTP origin instead of inside the host's app sandbox, it is not bound by the app CSP and can behave like an actual browser window: tab strip, omnibox with a security indicator, loading bar, back/forward/reload, and full-screen handoff.

The gateway binds loopback only and requires a per-process bearer token that is templated into the app shell, so the token never reaches the model. It serves:

- `/view` — the browser UI (granted to the app through `_meta.ui.csp.frameDomains`).
- `/stream` — an MJPEG stream fed by CDP `Page.startScreencast`, so video, canvas, and CSS animation render continuously instead of one screenshot per tool call. Focus emulation keeps rendering alive on the headless page.
- `/audio` — chunked PCM tapped out of the page's Web Audio graph and played back by Web Audio in the viewer's browser, the same way a local audio app renders sound. `--mute-audio` only silences Chromium's device sink, so the host machine stays quiet while the samples still arrive. Cross-origin media served without CORS headers taints the graph and stays silent; the picture is unaffected.
- `/events` — page URL/title/loading transitions.
- `/input` — batched pointer, wheel, keyboard, paste, and viewport events, dispatched through a per-session queue so keystrokes cannot interleave.

Browser actions still run server-side, and the model-facing tools are unchanged: when the gateway is unavailable the app falls back to the screenshot flow.

Browser controls:

- `FLUJO_BROWSER_ENABLED=0` turns the browser off for every agent, `1` allows it for every agent; either wins over the choice on the Connected apps page.
- `FLUJO_BROWSER_ALLOWED_ORIGINS=https://example.com,https://docs.example.com`: optional exact-origin allowlist.
- `FLUJO_BROWSER_RESTRICT_NAVIGATION=1`: opt into origin/private-host request restrictions (off by default).
- `FLUJO_BROWSER_ALLOW_PRIVATE_HOSTS=0`: in restricted mode, block loopback/private/local destinations.
- `FLUJO_BROWSER_MODE=sandbox|trusted`: isolated managed Chromium (default) or headed installed Chrome with a dedicated persistent profile.
- `FLUJO_BROWSER_EXECUTABLE_PATH`: use an operator-managed Chromium executable instead of Patchright's managed binary.
- `FLUJO_BROWSER_PROFILE_DIR`: trusted-mode profile directory; defaults to `<FLUJO_DATA_DIR>/browser-profile/trusted`.
- `FLUJO_BROWSER_LOCALE`: browser locale and `Accept-Language` identity; defaults to the host locale.
- `FLUJO_BROWSER_TIMEZONE_ID`: browser IANA timezone; defaults to the host timezone.
- `FLUJO_BROWSER_EXTENSION_DIRS`: path-delimiter-separated allowlist of absolute unpacked-extension directories; trusted mode only and requires channel `chromium`.
- `FLUJO_BROWSER_WINDOW_VISIBILITY=visible|offscreen|minimized`: keep trusted Chrome headed while controlling where its real desktop window appears; defaults to `visible`.
- `FLUJO_BROWSER_MAX_SESSIONS`: concurrent isolated contexts, 1–32 (default 4).
- `FLUJO_BROWSER_IDLE_TIMEOUT_MS`: idle cleanup interval, 10 seconds–24 hours (default 10 minutes).
- `FLUJO_BROWSER_MAX_REDIRECTS`: per-navigation document redirect cap, 0–50 (default 10).
- `FLUJO_BROWSER_SCREENSHOT_DIR`: optional screenshot artifact directory; defaults to `<FLUJO_DATA_DIR>/screenshots/browser`.
- `FLUJO_BROWSER_STREAM_ENABLED=0`: disable the live view gateway; the app falls back to screenshots.
- `FLUJO_BROWSER_STREAM_HOST` / `FLUJO_BROWSER_STREAM_PORT`: gateway bind address (default `127.0.0.1`) and port (default ephemeral).
- `FLUJO_BROWSER_STREAM_PUBLIC_ORIGIN`: advertise a different reachable origin when FLUJO runs behind a reverse proxy.
- `FLUJO_BROWSER_STREAM_QUALITY`: JPEG quality of the live stream, 10–95 (default 55).
- `FLUJO_BROWSER_STREAM_MAX_WIDTH` / `FLUJO_BROWSER_STREAM_MAX_HEIGHT`: streamed frame bounds (defaults 1600×1200).
- `FLUJO_BROWSER_STREAM_AUDIO=0`: stop capturing page audio (on by default).
- `FLUJO_BROWSER_VIEWPORT_WIDTH` / `FLUJO_BROWSER_VIEWPORT_HEIGHT`: initial viewport before the app reports its own size (defaults 1280×720).
- `FLUJO_BROWSER_CHANNEL`: browser channel (sandbox default `chromium`; trusted default `chrome`, with managed Chromium fallback).
- `FLUJO_BROWSER_HEADED=1|0`: headed state (sandbox defaults off; trusted defaults on).
- `FLUJO_BROWSER_AUDIO=1`: also let the managed browser play audio on the host's speakers.
- `FLUJO_BROWSER_ALLOW_SERVICE_WORKERS=1|0`: service-worker policy (sandbox defaults blocked; trusted defaults allowed).
- `FLUJO_BROWSER_RECORD_MAX_WIDTH` / `FLUJO_BROWSER_RECORD_MAX_HEIGHT`: safe recording ceiling (defaults 1920×1080).
- `FLUJO_BROWSER_RECORD_MAX_MS`: optional ceiling for `durationMs`, unset by default. Longer requests are refused with a message that names this setting; nothing is shortened silently. Recordings have no fixed time limit otherwise; see "Recording length and parts" in `mcp-servers/browser/README.md`.
- `FLUJO_BROWSER_INLINE_RECORDING_MAX_BYTES`: largest completed video embedded into the MCP result for automatic FLUJO capture (default 16 MiB); larger files remain at `outputPath`.
- `FLUJO_FFMPEG_PATH`: optional ffmpeg executable for audio muxing and MP4/MOV/WebM conversion; PATH is probed when unset.

The exposed contract is deliberately narrow: open, navigate/history/reload, snapshot, selector or coordinate click, focused or selector typing, key press, scroll, persisted PNG screenshot, and close. Apart from its own bounded screenshot artifact directory, it exposes no process execution, arbitrary host filesystem access, cookies, storage dumps, raw profiles, or unrestricted downloads.

The Bash server publishes `ui://bash/terminal` as a self-contained MCP App and
links it from `open_terminal`. The launcher is visible to the model and the app;
the raw PTY read/write/resize/close/list tools use `_meta.ui.visibility: ["app"]`
so they do not clutter model tool context. The terminal uses ConPTY on Windows
and a pseudoterminal on macOS/Linux, renders ANSI/VT output with xterm, accepts
keyboard and pasted input, and negotiates terminal size through app-only tools.
As with a normal terminal, stdout and stderr share the PTY stream.

Shell discovery, foreground/background commands, and PTY sessions share one
resolved executable plan. On Windows, explicit `shell: "bash"` launches the
absolute Git Bash path reported by `shell_info` and rejects WSL relay launchers;
results expose the executable as `shellPath`. PowerShell programs use BOM-free
UTF-16LE `-EncodedCommand` transport (and remain subject to Windows command-line
size limits). Background `write_stdin` preserves UTF-8 input by default; opt into
removing exactly one leading BOM with `bomPolicy: "strip-leading"`.

Foreground `run` calls stream merged output as MCP progress and send a liveness
heartbeat every ten seconds while they are silent. FLUJO forwards those updates
to the live run indicator and uses them to keep a finite client request timeout
alive. The Bash-side `timeout` defaults to 60 seconds, accepts any positive value
up to a 12-hour ceiling, and accepts `-1` to run until completion, cancellation,
or server shutdown. `wait` has the same timeout contract without killing the
background session when a finite wait expires. Because that timeout is a maximum,
`wait` returns immediately when the session completes; finite results report
`waitedMs`, `requestedTimeoutMs`, and `returnedEarly`. An early result also reports
`remainingSeconds` and recommends `sleep`, whose required `seconds` argument waits
for a fixed duration independent of session state. Both tools are cancellation-aware.

## System screenshot (internal `flujo` server, #366)

`system_screenshot` captures the host desktop — full virtual screen, a specific display, or a pixel region — using OS-native commands only (PowerShell/`System.Drawing` on Windows, `/usr/sbin/screencapture` on macOS, `grim`/`import`/`spectacle`/`gnome-screenshot` probing on Linux). It is unrelated to the browser server: it captures *whatever is on the machine*, including unrelated windows and applications, and is not a way to verify rendered HTML (use the browser server's `browser_capture_page` for that).

The person at the computer is asked in the chat before an agent's first picture, and can take the permission back under **Connected apps > On this computer**. It is not offered when other computers can reach FLUJO, and refused for work that began outside this computer. `FLUJO_SYSTEM_SCREENSHOT_ENABLED=1` allows it for every agent without a question, for whoever hosts FLUJO. It also refuses to run when no interactive desktop session is detectable (headless Linux with no `DISPLAY`/`WAYLAND_DISPLAY`; a Windows session with no `SESSIONNAME`). Every OS command is spawned as an argv array — never a shell string — so no caller-supplied value can change what executes; on Windows, per-call parameters (mode, display index, region) flow through environment variables into a single fixed PowerShell script rather than being interpolated into script text.

## Roots and operator policy

The filesystem server reads MCP client roots and treats `FLUJO_FS_ROOTS` as an operator hard ceiling. The bash server uses `FLUJO_BASH_ROOTS`, falling back to `FLUJO_FS_ROOTS`. Client roots may narrow an environment ceiling but cannot widen it. When no ceiling or client roots exist, the standalone server falls back to `FLUJO_DATA_DIR`.

Relevant variables:

- `FLUJO_DATA_DIR`: base for relative paths and the no-roots fallback.
- `FLUJO_FS_ROOTS`: path-delimited filesystem ceiling; also the bash fallback ceiling.
- `FLUJO_BASH_ROOTS`: path-delimited bash working-directory ceiling.
- `FLUJO_BASH_COMMAND_MAX_TIMEOUT_MS`: positive-value ceiling for foreground `run` and `wait` timeouts (default 12 hours); `timeout: -1` explicitly disables their Bash-side timer.
- `FLUJO_MCP_DEBUG=1`: enables package debug diagnostics on stderr.

Filesystem resource reads re-check confinement against current roots. The touched-file registry stores at most 200 descriptors and serves current file content with the existing response-size cap.

## Shutdown and troubleshooting

Closing the MCP client closes the stdio transport. Signal handlers close the server, and the bash package ends active commands together with every program they started: through the process group on Linux and macOS (`SIGTERM`, then `SIGKILL`). On Windows each command carries a mark in its environment (`FLUJO_COMMAND`) that its programs inherit; the server runs `taskkill /T /F` and then ends every program with that mark, including ones whose parent is already gone (Git Bash, `start /b`, `Start-Process`). The same happens on `kill`, when a command hits its time limit and when a chat is stopped. A command started with `detached` outlives its chat but not the server. What a command that already finished left running is ended only by `kill`.

If a built-in server cannot connect:

1. Run `npm run build:mcp` and confirm the package's `dist/index.js` exists.
2. Check the MCP server stderr log; protocol output must never be written to stdout.
3. Confirm configured roots fall within the operator ceiling.
4. For `mcp-flujo`, confirm `FLUJO_BASE_URL` points at the running local FLUJO instance. The copy FLUJO starts itself gets it automatically, unless its settings hold an address on another computer.
