# Workspaces

Workspaces (issue #406) give one FLUJO installation several independent sets of
data. Each workspace has its own flows, models, conversations, MCP servers,
planned executions and settings; no workspace-owned application data is shared
between them. Process-level controls such as update checks, network exposure,
telemetry and workspace discovery remain installation-wide because they do not
contain workspace user data.

A workspace is a **logical namespace inside the existing data root**, not a
second installation. There is still one FLUJO process, one application install
and one `FLUJO_DATA_DIR`.

Each workspace can also own a list of backend filesystem folders. Use **Name
and folders** in the workspace menu to add or remove them. The list is stored in
`.workspace.json` inside the managed workspace directory and is inherited by
every MCP server at runtime through `roots/list`; individual server and flow-node
roots remain additive. Editing the list does not rewrite server configuration or
restart processes: connected servers receive `notifications/roots/list_changed`
and the next roots request resolves the current workspace list.

Whether these folders also limit what tool servers may touch is the
**Settings → Privacy and access → Folders apps may use** choice (#1492): "Every
folder" gives every server the whole computer, "Only project folders" limits every
chat to the folders, and "The folder of the chat" (the default, saved as "auto")
limits a chat that belongs to a project and leaves a chat without a project
free. One server connection serves every chat, so under "Auto" `roots/list`
cannot answer per chat: the shipped `bash` and `filesystem` servers get the
whole computer there and FLUJO sends the folders with each call of a project
chat (`_meta.flujo.roots`, which can only narrow the server's roots); every
other server gets the folders whenever the workspace has a project. Only a copy
that declares `capabilities.experimental["io.flujo/call-folders"]` counts as
shipped here, so a copy from an older FLUJO (or one whose edit removed that
declaration) is limited like any other server. On Windows "the whole computer"
also includes the share of every configured, project or chat folder on a
network share or in WSL (`\\wsl.localhost\Ubuntu\`), for every server, so
"Off" is never narrower than "Auto". A call that
names no working folder starts in the chat's project folder, else in FLUJO's
data folder when it is allowed, else in the first allowed folder (#1494).

The AI is told the chat's folder with every message: FLUJO adds the line
`[FLUJO] Working folder: …` (about 23 tokens) to what it sends, so a changed
folder is known from the next message on. A chat without a project folder gets
no such line, and once a chat lost its folder the line says `none`. This is the
same for every AI that works on this computer's files. An outside agent and a
model of a linked machine work on another computer, where this folder does not
exist: their messages have no such line. When the chat's own tools travel along
to a linked machine, each tool says where it runs and which folder the chat has
there. Codex
no longer names the internal folder FLUJO runs it in; Claude Code always does, so
FLUJO tells the model that this one is not yours. An app that calls FLUJO with
tools of its own hears a folder only when the chat was put in one.

The `filesystem` server also remembers the files the AI opened or changed, in all
chats, and offers them as resources: in the chat's "@" list and to the AI. A chat
that belongs to a project is offered the files in the folder it works in and the
ones touched from there, not those of another project. A chat that works in a
worktree is offered that worktree's files, not those of the main folder. A chat
without a project and the lists outside a chat (such as the MCP page) show all of
them. This only shortens the list: a file you pick yourself in an agent or a
prompt is read as before.

## On-disk layout

```text
<FLUJO_DATA_DIR or app root>/        # the data root — unchanged meaning
  workspaces/
    .workspace-layout.json           # migration marker (see below)
    default-workspace/
      db/
      mcp-servers/
      userdata/
      snapshots/
      screenshots/
      recordings/
      browser-profile/
      bash-utils/
      artifacts/
    <other-workspace>/
      db/
      mcp-servers/
      userdata/
      snapshots/
      screenshots/
      recordings/
      browser-profile/
      bash-utils/
      artifacts/
```

All writable application state lives below the selected workspace: models,
flows, conversations, automations, global environment variables and settings in
`db/`; installed MCP servers in `mcp-servers/`; user files and generated runtime
data in the remaining roots. The application retains the canonical shipped MCP
packages for development, packaging and updates. New workspaces receive separate
copies of those packages and run their copies; every shipped server receives the
selected workspace as its `FLUJO_DATA_DIR`.

### Built-in MCP packages

The canonical packages stay in `<application>/mcp-servers/`. Creating a workspace
copies the distributed package files into its own `mcp-servers/` directory.
A Git development checkout includes source and build inputs; an npm installation
can copy only the compiled assets and other files included in its distribution.
The app's bundled MCP build must succeed before creating runnable copies.

Package code and artifacts are independent copies. Installed dependencies remain
shared through managed links resolved from the installation's actual Node package
search paths: one `node_modules` directory link for a common dependency root, or
individual package links for mixed hoisting.
This resolves ESM imports even when `FLUJO_DATA_DIR` is outside the repository,
without a background npm install or browser download. It does not create a
process or dependency security boundary.

Startup brings a copy nobody edited up to date when the installation is a
newer FLUJO version, so application updates reach the built-in servers of
existing workspaces. Only the shipped files are swapped, one by one; files
someone added to the copy's folder stay. A copy whose shipped files were
changed by hand keeps its own code. Installations of the same or an older
version that share the data folder leave the copy alone, so they never swap
it back and forth. One process updates a copy at a time
(`.flujo-lock-<package>`), and each swap is recorded first
(`.flujo-journal-<package>.json`), so a swap that stops part-way is finished
or undone at the next start. Shipped launch records use
workspace-relative paths so renaming a workspace does not leave its servers
pointing at the old directory. User-owned configurations keep their own paths.

For managed workspace copies, snapshot worker preparation reconstructs ordinary
built-ins from the target installation and verifies the required package assets
against provenance and runtime hashes. This does not prove identical dependency
trees; legacy app-root transfer plans retain their existing behavior. Edited or
unverifiable workspace package code must be packaged explicitly before transfer;
the snapshot path must not silently substitute different code. Dependencies are
prepared on the destination, not transferred as links to the source computer.

Managed MCP children also receive an internal `FLUJO_PARENT_DATA_DIR` marker
containing the installation data root. MCP packages continue to use their
workspace-scoped `FLUJO_DATA_DIR`; the marker matters only if a child command
launches FLUJO again. Command-spawning packages pass that marker together with
`FLUJO_WORKSPACE`; in that case FLUJO prefers the marker, preventing the
workspace path from being misread as a new parent and expanded into recursive
`workspaces/<workspace>/workspaces/<workspace>` trees. Operators should
continue setting only `FLUJO_DATA_DIR`.

There is no application-owned top-level `outputs/` directory. Run outputs are
stored by the run-resource services inside the workspace database; the legacy
top-level `artifacts/` root is nevertheless migrated so older installations do
not strand generated files.

`FLUJO_DATA_DIR` keeps its previous meaning: it is the **parent** root that
contains `workspaces/`. Docker volumes, `npx flujo-ai` and packaged installs need no
configuration change.

## Migration from a pre-workspace install

On the first start after upgrading, `migrateWorkspaceLayout()` starts immediately
and remains an awaited storage barrier before providers, storage verification,
the sandbox, MCP startup and the scheduler. The static application shell is
allowed to render while that barrier runs, so the browser shows migration status
instead of hanging on an accepted TCP connection. Workspace-sensitive requests
share the readiness promise; workspace discovery returns a retryable `503` with
`WORKSPACE_LAYOUT_PREPARING` and the shell polls it until completion, so no data
request can race the old layout.

A failed preparation is tried again by itself after a pause that starts at one
second and doubles up to five, so FLUJO never needs a restart to recover
(#1452). A request that meets a failed preparation waits for the next attempt.
After one failure the page keeps showing the migration status; once two
attempts in a row have failed, discovery answers `WORKSPACE_LAYOUT_UNAVAILABLE`
until one succeeds, with the reason and the data folder (`problem`; not for somebody
who has not signed in). The page and, once for each reason, the terminal say it in
one sentence, for example that FLUJO may not write in its data folder, with the
command that gives it back where one helps (`command`). The page keeps
asking and opens by itself once an attempt succeeds.

When there is something to move, its progress is visible in the server console in
runtime builds. Otherwise nothing is said about it.
A color-capable interactive terminal at least 56 columns by 18 rows opens the
full-screen, slow-scrolling FLUJO riverside landscape by default; its HUD uses
real migration telemetry. Pressing `Q` or `Esc` restores the terminal and lets
the same migration continue with a durable, line-oriented transcript. Pipes,
CI, services, dumb terminals and containers without a TTY select that transcript
automatically so log collectors never receive cursor-control output.

The transcript reports every inventory, recovery and transaction checkpoint,
including aggregate file/directory/link/byte counts and measured processing
time, without printing individual filenames. FLUJO chooses the output by
itself from the terminal: the full-screen scene, a compact animation, compact
ASCII or the plain transcript. The standard `NO_COLOR` setting disables color
and the full-screen scene.

The current layout mover prefers directory renames and merges populated
destinations when necessary. For legacy data collisions, source files replace
destination files; this is not a conflict-preserving transactional overlay.
Keep a backup of legacy data when operating on an installation that has both
populated layouts.

The database overlay includes all historical locations: `db/`,
`.next/storage/` and `storage/`. The migration also covers `mcp-servers/`,
`userdata/`, `snapshots/`, `screenshots/`, `recordings/`, `browser-profile/`,
`bash-utils/` and `artifacts/`. In source checkouts, shipped MCP code is preserved
while runtime-installed MCP directories move. Runtime screenshots/profile data
written by older browser-server builds beneath
`mcp-servers/browser/userdata/` is mapped into the corresponding workspace root.

Application and data roots are compared after filesystem resolution, so an
application-root junction or symlink alias does not make bundled source packages
look like legacy user data. The base `bash`, `browser`, `filesystem`, `flujo` and
`shared` packages, README and build helper remain in the application directory.
Managed workspace directories themselves must still be real directories.

The mover records outcomes and errors in `workspaces/.workspace-layout.json`.
A completed marker skips further folder moves on later starts. The previous
transaction journals, heartbeat locks and Python rename helpers are no longer
part of this mover; their obsolete artifacts are cleaned up. Do not infer
transactional rollback or mid-move crash recovery from the marker. Inspect the
recorded paths and errors before manually repairing an interrupted migration.

## Selecting a workspace

### API

Every workspace-sensitive endpoint accepts an **optional** `workspace` query
parameter (or an `x-flujo-workspace` header):

```http
GET /v1/chat/conversations                      # default-workspace
GET /v1/chat/conversations?workspace=research    # the "research" workspace
```

| Situation | Response |
| --- | --- |
| parameter omitted | uses `default-workspace` — identical to pre-#406 behaviour |
| syntactically invalid name | `400` |
| valid name, no such workspace | `404` (workspaces are never created implicitly) |

A workspace's `name` is the name of its folder and its id in requests; it never
changes. It is an **identifier, not a path** and must match
`^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$`, which excludes `.`, `..`, separators, drive
letters, UNC prefixes, whitespace, control characters and percent-encoding. The
resolved directory is additionally containment-checked against `workspaces/`.
Windows device names (`CON`, `NUL`, `COM1`, and so on), case-only aliases and
symlink/junction workspace roots are rejected on every platform.

`GET /api/workspaces` lists the workspaces that exist on disk, with a
deterministic color per workspace:

```json
{
  "workspaces": [
    { "name": "default-workspace", "color": "#6656E8", "isDefault": true },
    { "name": "research", "color": "#2E9E5B", "isDefault": false },
    { "name": "research-2", "title": "Research", "color": "#C2410C", "isDefault": false }
  ],
  "defaultWorkspace": "default-workspace"
}
```

`title` is the name a person gave the workspace, when it is not the folder's
name. It may be any text, and two workspaces may have the same one; lists then
show the folder's name beside it ("Research (research-2)").

### UI

The workspace menu at the top of the left column shows the current workspace and
leads to the others. The selection is persisted per browser
under `flujo-ui:workspace` and is attached automatically to every same-origin
`/api/...` and `/v1/...` request. Switching reloads the page so no cached record
from the previous workspace can survive the switch. If a persisted workspace no
longer exists, the UI falls back visibly to `default-workspace`.

Only the tab where you switch reloads. Every other open FLUJO tab keeps its own
workspace, so a half-written message there is not lost, and shows "This tab is
still on workspace … Another tab switched to …" with **Switch this tab** and
**Stay here** (#1552). Its requests keep naming its own workspace, and it stays
there after its own reloads too (remembered per tab in `sessionStorage` under
`flujo-ui:tab-workspace`) until you switch it.

## Creating and removing workspaces

Use the **Workspaces** menu to create, edit or delete a workspace. The API supports
`POST /api/workspaces` with `{"name":"research"}`, `PATCH` with
`{"name":"research","title":"Our research"}`, and `DELETE` with
`{"name":"research"}`. Creation prepares workspace directories and independent
copies of the shipped MCP packages. Editing can also update the workspace's
shared folder roots (`roots`; leave out `title` to change only these). FLUJO makes a free folder name from the given one, and a
rename changes only the title, so it works for every workspace, also while
something runs in it. The default workspace cannot be deleted. Any other one is
deleted at once and can be brought back for 30 days, with everything that worked
in it: with "Undo", under **Recently deleted** in the same menu, or with "Bring
it back" in every window that still shows it. "Delete for good" there removes its
files now. Creating or switching workspaces reloads the UI.

Administrators can also create a directory manually:

```bash
mkdir -p "<data root>/workspaces/research"
```

FLUJO creates the complete runtime directory set shown above when it initializes
the workspace. At process start it initializes every discovered workspace
sequentially, so schedules and webhooks are armed even when no browser tab opens
that workspace. Restart FLUJO after creating a workspace directory so its
background MCP and automation services join that startup sweep. One workspace's
service failure is isolated from the others.

Only the default workspace starts its tool servers with FLUJO. Every other
workspace starts its always-on servers at boot and the rest the first time
someone opens it; before that, a flow or schedule there starts each server it
uses on its first call. Each workspace's bundled servers alone hold 200 to 300 MB,
so starting them all made 25 rarely used workspaces cost about 7 GB at rest.

## Backup and restore

Backup and restore operate on **one** workspace: the selected one. A backup
archive can never contain another workspace's files, and restore refuses archive
entries that would escape the target workspace.

New archives record `workspace` and `workspaceLayoutVersion` in
`backup-info.json`. Legacy archives that lack those fields restore into the
selected workspace, which for an untouched client means `default-workspace` —
exactly where their data used to live.

Aggregate multi-workspace export/import is deliberately out of scope.

## Notes for contributors

- Use `getWorkspaceDataDir()` (from `src/utils/workspace.ts`) for anything that
  belongs to a workspace — including databases, MCP runtime installs, userdata,
  profiles and generated media. Use `getDataDir()` only for installation-wide
  layout metadata and migration sources.
- Never capture a workspace path in a module-level constant. The workspace is
  per-request ambient context (`AsyncLocalStorage`); a constant pins the whole
  process to whichever workspace loaded the module first.
- Any process-wide cache, write chain or registry keyed by an id that is only
  unique *within* a workspace (conversation id, MCP server name, KV scope) must
  include `workspaceCacheKey(...)`, or one workspace will serve another's data.
- Callbacks that outlive the request (timers, watchers, event listeners) must
  re-establish their workspace with `runWithWorkspace()` or
  `bindToCurrentWorkspace()`.
- New workspace-sensitive routes should be wrapped with `withWorkspaceRoute`
  from `src/app/api/_workspace.ts` rather than parsing the parameter themselves.
