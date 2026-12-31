# Run the npm package

```bash
npx flujo-ai@latest
```

This runs a prebuilt FLUJO with no git clone or local build. Your data lives in
`~/.flujo` by default (override with `FLUJO_DATA_DIR`); the port defaults to 4200
(`--port` / `FLUJO_PORT`). Both can also be changed under **Settings → Storage and backup** ("Folder for your data") and
**Settings → Running and limits** ("Address of FLUJO on this computer"): your data comes along when you want it to, and the page
opens at the new address by itself. What does not work at a start is left out, and FLUJO starts
with what worked last. The browser opens automatically unless you pass
`--no-open`. The data folder, or a folder above it, may be a link, for example to
a bigger disk; while that disk is not connected, FLUJO says so and does not start
an empty one. MCP servers may still need `git`, `python`/`uv`, or Node on your
`PATH`. When there is a newer version, FLUJO says so and
[renews itself with one click](new-versions.md). (The npm package is
`flujo-ai` — the name `flujo` is blocked by npm's similarity rules — but the
installed command is still `flujo`.)

The first start takes a few minutes, because npm downloads FLUJO first (about
800 MB); it shows only a turning line meanwhile. Later starts take seconds. The
window then says where to open FLUJO and where your data is. While you already
work, FLUJO gets the browser for its browser app in the background (about 200 MB,
once); the page Apps shows it at that app. `FLUJO_SKIP_PATCHRIGHT_DOWNLOAD=1`
leaves it out. When the download does not work, that line says why. If a start says that another program uses the port, use the free
one it names.

Leave the window open while you use FLUJO. Ctrl+C or closing the window ends it
and everything its tools started. If something is not saved yet, for example because the disk is full, one line says what, and FLUJO
closes once it is saved. Ctrl+C again closes it at once and gives that up.

Embedding launchers can set `FLUJO_BOOTSTRAP_DIR` to an absolute directory before
starting FLUJO. Both the npm entry point and the Next launcher then load dotenv
files and keep runtime environment settings in that directory. An empty or
relative override fails before loading dotenv. Without the override, the npm
entry point uses `~/.flujo`, and the Next launcher uses its working directory
(or `/app/data` in a container). The override selects environment settings only;
set `FLUJO_DATA_DIR` and `FLUJO_LOCAL_INSTANCE_DIR` separately when isolating an
embedded instance's data and discovery records. `FLUJO_DEFAULT_DATA_DIR` (an
absolute directory) replaces only the `~/.flujo` data default: a
`FLUJO_DATA_DIR` from the environment or the dotenv files still wins. The
Windows installer sets it and `FLUJO_BOOTSTRAP_DIR` to its install folder. Supply a clean child environment
as well: this option does not clear already inherited credentials or settings.
Keep data and discovery directories outside the package's `public` and
`.next/static` folders; native launchers reject direct or aliased locations there.

[Back to installation](install.md) · [Start here](README.md)
