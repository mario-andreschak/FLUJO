# Production operations: private installation and worker diagnostics

`GET /api/operations/status?workspace=<name>` gives an authenticated, bounded
metadata sample for one workspace. The CLI below records it without executing a
flow, reconciling a scheduler, accepting an approval, starting an MCP server,
clearing recovery uncertainty or repairing storage.

This is a source implementation for #570. Qualification of exact released
artifacts and their operator upgrade/rollback exercises, plus the independent
#564 scorecard review, remain required. Independent source-profile acceptance
is linked below. Shared deployment design #573 is proposed;
#574/#575 and #212 do not become supported through this diagnostic endpoint.

## Choose and record the installation

Record the release version, full source revision, artifact URL, independent
artifact digest/integrity, OS/architecture, Node version, deployment profile,
workspace and protected data-root location. Retain the prior artifact and a
verified pre-upgrade backup. A mutable `latest` tag or a runtime's revision field
does not identify the exact bytes that were installed.

| Profile | Launch and persistent storage | Qualification still needed |
| --- | --- | --- |
| npm, Windows or Linux | Use an explicitly pinned `flujo-ai` version with a Node runtime admitted by that package's `engines` (`^22.23.4` or `^24.22.1` in this source). The installed `flujo` command accepts `--no-open --port 4200`; set `FLUJO_DATA_DIR` to a dedicated protected directory. Retain npm's SRI and the source/release mapping. | Exact package startup, owner authentication, diagnosis, upgrade and restored-data checks on both OS profiles. |
| Windows stable installer | Use the exact versioned release asset and verify its digest. Retain its installation manifest and revision/channel. Keep application checkout and `FLUJO_DATA_DIR` separate; run as the installation's dedicated user. | Networked bootstrapper plus runtime upgrade/rollback on a non-author machine. A script fetched from `main` is a development-channel install. |
| Linux source installation | Check out the pinned commit in a dedicated application directory, use its lockfile with `npm ci --include=dev`, build once, and supervise `npm start -- --hostname 127.0.0.1 --port 4200` under the installation account. Keep the complete data root outside the source checkout. | Exact source/build mapping, service stop/restart, descendants, browser/MCP dependencies and distribution-specific service integration. |
| Container, Windows/Linux Docker host | Pull an independently recorded immutable image digest. Run its non-root application user and mount the complete `/app/data` root. Bind both application and MCP Apps listeners to host loopback unless the authenticated ingress profile has been qualified. | Exact image, platform, mounts, OS enforcement, resource limits, MCP grant/removal, reboot and recovery. Image labels and self-reported revision alone are insufficient. |
| Persistent worker | Use the existing encrypted snapshot bootstrap and dedicated worker bearer, selected workspace and persistent complete data root. Add recovery ID/epoch only for the supported worker-local cron profile. | Actual bootstrap, opted-in recurring effect, kill/restart, copied-sibling suppression, stale authority, retained approval and original-effect observation. |

For a new container installation, the persistent mount is one named volume at
`/app/data`, not just `/app/data/workspaces`. Installation-local state such as
`.worker-local-recovery`, local-instance registration and independently protected
key material can live outside the workspace subtree. Never share that volume or
its authority with another independently active worker. The Compose file of the
repository keeps three older volumes inside that mount; an install from before it
takes the rest along as [described for Docker](../start-here/docker.md#keep-what-is-in-an-older-container).
FLUJO warns on its page and in its log when `/app/data` is not kept. Docker
documents [volume persistence and backup](https://docs.docker.com/engine/storage/volumes/).

Run a container without privileged mode, host filesystem roots or the host Docker
socket. Select mounts, egress, capabilities, memory/CPU/PID limits and log
rotation for the actual MCP/browser workload, then test those exact settings.
Failure of an isolated MCP profile must remain a failure, without a trusted-host
downgrade. These are deployment requirements, not evidence that a sample Compose
file passes them. See [Docker's daemon and capability security guidance](https://docs.docker.com/engine/security/)
and the [MCP isolation contract](../security/mcp-isolation-v1-evidence.md).

On Linux, protect the installation's private root and files with its account and
0700/0600 permissions. On Windows, verify owner-only DACLs and ownership;
`chmod(0600)` does not establish those Windows permissions. The local launcher
has a Windows ACL preparation/check path; an unavailable check must be diagnosed
without bypassing it. Microsoft describes the inspection and modification
semantics of [icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls).
Protect bearer provisioning and encryption unlock independently; follow the
[owner access contract](../security/owner-access-v1.md) and the selected credential
protection profile. A public default password or a key next to its ciphertext is
not an independent private protection boundary.

Keep the main listener private. Any approved HTTPS reverse proxy must preserve
the authentication/workspace boundaries and the distinct MCP Apps sandbox
origin; see [MCP Apps deployment](../features/mcp/apps.md). A single owner bearer
does not implement user sessions, resource sharing or multi-user isolation.

A host that runs one FLUJO per customer sets `FLUJO_HOSTED_CUSTOMER=1` in the
process environment. FLUJO then refuses Claude Code, Codex and Antigravity
models, outside Ultrateam members and installing those programs; see the
[hosted customer policy](../security/hosted-customer-policy.md).

## Capture an operator sample

Use `scripts/operations-inspect.mjs` from the exact package or pinned source.
Set `FLUJO_OPERATIONS_TOKEN` in the diagnostic process through the operator's
protected secret configuration; do not pass it on the command line or place it
in a URL. In worker mode this is the existing `FLUJO_SNAPSHOT_CONTROL_TOKEN`.
In the owner profile it is an owner-policy credential with both `control:admin`
and `secrets:read` scopes, because these are the existing conservative control
capabilities. A separate narrowly scoped operator credential is not implemented.
Anonymous loopback access is refused by this endpoint as well.

After provisioning the environment bearer, Windows PowerShell:

```powershell
node scripts/operations-inspect.mjs `
  --base-url http://127.0.0.1:4200 `
  --workspace default-workspace `
  --expected-revision <full-lowercase-source-revision> `
  --report C:\OperatorEvidence\new-observation.json
```

Linux:

```bash
node scripts/operations-inspect.mjs \
  --base-url http://127.0.0.1:4200 \
  --workspace default-workspace \
  --expected-revision <full-lowercase-source-revision> \
  --report /srv/operator-evidence/new-observation.json
```

Replace the revision placeholder with all 40 lowercase hex characters, and use a
new absolute report path whose parent already exists. The CLI refuses to
overwrite it. Omitting `--report` prints the projected metadata to standard
output. In an npm installation, invoke the script at the installed package path;
do not assume a current directory contains the source repository.

The CLI performs one authenticated GET. It allows HTTP only for `localhost`,
`127.0.0.1` or `::1`; other hosts require HTTPS. Base URLs must have no embedded
credentials, query, fragment or path prefix. Redirects are refused without
forwarding the bearer. The default deadline is 10 seconds and the response
budget is 2 MiB. Unknown fields and raw response/error bodies do not enter the
report. The server has 200 rows per resource category, 2 MiB per diagnostic JSON
file and an 8 MiB shared workspace-file read budget. Its recovery control files
are separately bounded to 8192 bytes, including growth after opening.

Schema version 2 requires `observationProcessId`, an opaque UUID stable for the
observing Node process, plus explicit memory and MCP scope. It changes after
process replacement and is shared across that process's workspace samples.
For a subsequent sample, `--expected-process-id <UUID>` refuses a different
self-reported process. This is correlation metadata, not an OS birth identity,
authenticated artifact mapping or authority to signal a process. A balanced
proxy may return another process and the CLI must report that mismatch. Neither
a matching revision nor this UUID establishes actual runtime acceptance; the
report always records `runtimeAcceptance: false` and an unverified artifact digest.

| CLI exit | Interpretation |
| --- | --- |
| `0` | Complete bounded sample, matching self-reported revision, no reported warning. Does not mean healthy deployment or accepted grade. |
| `2` | Partial/truncated source, unavailable probe, revision missing/mismatched, or warning requiring investigation. |
| `1` | Authentication/HTTP refusal, redirect, invalid metadata/workspace/process correlation, deadline, byte limit, transport or report-write failure. Raw error bodies are withheld. |

401/403 require inspection of the correct current bearer, scopes, workspace and
revocation/expiry. Do not weaken authentication to get a sample. A worker's 503
can mean it is not ready; inspect its owned supervisor/bootstrap status privately
and the actual persistent mount before attempting another launch. A missing
revision requires external artifact verification, not setting an environment
variable to manufacture a match.

The endpoint authenticates before workspace selection and rechecks authority,
unlock and readiness after awaited observations. It applies the standard workspace layout/unlock and
worker-ready gates. That wrapper can ensure missing namespace directories;
observation does not invoke workflow mutation, terminal reconciliation or
corrupt-file backup/repair. The sample is non-atomic: other authorized work can
change while it is collected. It is not an execution admission barrier, an audit
ledger, a provider authentication probe or proof of remote/descendant cleanup.

## Diagnose the sample without replaying uncertain work

| Observation | Operator action |
| --- | --- |
| `enabled-plan-unarmed` | Inspect global pause, bootstrap and local provenance/opt-in/generation/definition. Readiness and an enabled row do not enroll a copied schedule. |
| `unresolved-worker-admission` | Retain the original plan generation and pending run ID. Census its actual conversation, approval, owned runtime and original external outcome. Keep replacement execution fenced; an indexed completed row or cancellation ACK is insufficient. |
| `run-error-hint:timeout` or `:rate-limit` | Inspect the original run/provider outcome and current budget/OFF/retry policy before any retry. The hint classifies text; it does not prove the provider was contacted or that an effect failed. |
| `run-error-hint:bad-request` or `:authentication` | Diagnose the original request or credential through the protected provider profile. Do not publish raw headers, prompts, requests or provider errors. Do not automatically rotate/replay. |
| `approval-index-needs-census` | The durable index is discoverability metadata. Verify that the exact stored conversation and pending call still exist before an explicit approval decision. Diagnostics neither prune the index nor accept/reject the call. |
| `shutdown-exit-unobserved` | Match runtime UUID and generation against actual owned process/OS observations. Cold/error state, missing cache and close/stop acknowledgement do not prove exit. A CLI exit also does not prove isolated container removal. |
| `rss-budget-reached` | Inspect the sampled process RSS against the memory threshold. The threshold can be changed only by tests. It is an alert threshold, not enforcement or an agreed scorecard memory limit. Observe children/container resources separately. |
| `diagnostic-source-unavailable` or `diagnostic-row-budget-reached` | Treat the observation as partial. Inspect protected storage, permissions, size/corruption and the relevant complete source through an authorized bounded procedure. No silent empty/healthy fallback or automatic repair. |

Scheduler, active-run and MCP records apply to this process and workspace; foreign
MCP records are filtered and a scheduler workspace mismatch refuses the sample.
RSS and heap values cover the observing process across all its workspaces, without
children or other application processes. They cannot establish a workspace's
memory consumption or a total deployment budget. Approval and
history rows are explicitly unverified durable indices. Shutdown facts are
reported only for a matching process-local runtime UUID, workspace, server and
generation. No receipt from a previous runtime is adopted after a restart.
Absent/corrupt stored pause is represented by `null`, not a successful unpause.

The [worker-local recovery contract](../engineering/contracts/worker-local-schedule-recovery.md)
supports ordinary cron, skip overlap and unrestricted/singleton start policies.
It keeps one bounded missed-occurrence catch-up and private write-ahead admission.
Signed local terminal observation may reconcile on the normal recovery path;
this status endpoint deliberately leaves it untouched. Persona/other trigger,
parallel/queue, emergency/exclusive/barrier recovery remain outside this profile.
There is no exactly-once guarantee for an external effect.

## Back up, upgrade, restore and roll back

Record the current artifacts and observation before an upgrade. Census active
work, approvals and owned processes; apply current pause/OFF/budget authority
before entering a maintenance window. Obtain actual terminal/exit observations
where required and preserve unresolved records. Quiesce the installation's
writers before a full offline backup; copying a changing directory is not a
coherent capture.

Use the format appropriate to the operation:

| Backup/restore | Meaning and limit |
| --- | --- |
| Selective `/api/backups`, or `/api/backup` → `/api/restore` in one request | `backup-info.json` version `1.1` (`1.0` stays readable), selected ordinary records for one workspace, of any size. `/api/backups` works in the background, keeps the file in `<workspace>/backups/` and goes on after a restart. Current exports omit encryption metadata, raw server folders and recognized model/MCP/environment credentials. A non-secret note records which nearby AI connections had a real key so the restore report names them; the key itself remains omitted. Connections need reconfiguration after restore. Older archives can still contain credentials, and secrets in user-authored prose/code are not detected. Review and protect archives before sharing. This is not a complete installation or scheduler/approval recovery backup. |
| Snapshot format 2 | The [coherent snapshot protocol](../features/hot-clone-workspace.md) has a capture barrier, manifest/member digests, layout/protocol/version checks and explicit sensitive transfer. Download and verify before finalize. Restore is a controlled workspace fork, not live bidirectional replication. Copied schedules stay suppressed; installation-local provenance is excluded. |
| Offline complete data-root + external private configuration | Installation disaster recovery includes all namespace and installation-private state plus separately backed-up protected key/policy/authority material. Keep a single active restored installation. A complete duplicate with identical authority is not fenced by local HMAC provenance alone. |

If workspace migration reports an incomplete move, keep the complete data root
and stop the installation. Free disk space or repair storage access, then restart
the same application against that root. Workspace requests and readiness stay
unavailable until required moves, link remapping and configuration writes finish.
The existing initialization button does not retry a failed layout in the same
process. A successful earlier file move is retained; there is no whole-migration
rollback. Ordinary file collisions atomically take the legacy source contents.
An incompatible file/directory/link collision keeps both entries and requires
choosing the intended contents before restart. An unsafe legacy root is left
untouched with a warning.

Keep `workspaces/.workspace-layout.links.json` while recovery is pending. It
records changed links before folder moves and permits restart after interruption
between unlink and recreation, including Windows junctions. It is removed only
after required work and completion-marker publication succeed. Do not edit it or
remove it to force readiness. A changed link identity or unavailable Windows
junction target requires fixing the obstruction first. Old
`.workspace-migrations` staging that still contains payload is preserved with
its journals; recover it with the previous artifact/instructions before upgrading.
These controls preserve interrupted operations; they do not fence a second
independently active installation or establish an installed-release qualification.

Preflight the selected candidate's schema/layout and protected-credential
migration. Restore an encrypted, verified backup into a separate owned staging
root; keep its original account/domain/IDs and uncertainty bindings. Verify
record recovery and policy state before publishing the root. Test interrupted
migration, invalid archive, disk full/permission denial and failure between each
staging/commit step. Never solve a failed migration by deleting its journal,
pending admission or old encrypted data. Credential migration acceptance is owned
by its Security contract; a successful selective flow restore does not qualify it.

Upgrade code/image only after the staging drill passes. Start with the exact
candidate and intended protected mount/configuration, inspect readiness and a
fresh operator sample, then explicitly admit the intended local work. Preserve
copied/stale work suppression. A rollback consists of the retained artifact and
its compatible verified data/configuration snapshot; switching code while keeping
an incompatible migrated data root is not verified rollback.

Log retention must be bounded by the actual supervisor/container configuration
and protect any private runtime logs. These reports contain metadata identifiers
and counts, with no prompt/output/tool arguments, command/env, bearer or raw
provider/filesystem error. Retain report digests and reviewer access to originals.
Do not describe them as a signed or tamper-proof audit trail.

## Checks on the shipped forms

`scripts/packaged-acceptance.mjs` runs one set of backup, restart, upgrade, MCP,
disk-full, schedule and restore checks against FLUJO as people install it, not
against a source build:

| Shipped form | Where CI runs it | Command |
| --- | --- | --- |
| npm package, Linux and Windows | `verify-full.yml` production build (both systems), and the npm release before publishing | `--form npm --pack` or `--form npm --tarballs DIR` |
| Windows installer | `verify-full.yml` "Installed Windows build acceptance" (packs the revision's build like a release, compiles `flujo-setup.exe` and installs those files with it), and `installer.yml` on Windows Server 2022 and 2025 | `--form npm --app-root DIR\app\node_modules\flujo-ai` |
| Docker image | `verify-full.yml` "Docker image acceptance" (builds the image from the revision), and `publish-image.yml` before the image is pushed | `--form docker --image ID` |

Every run uses a new, empty data folder on its own small volume (a 256 MiB
tmpfs on Linux, a virtual disk on Windows, a disk image on macOS, a tmpfs volume
for Docker) and its own port:

1. Start the app and wait until it has finished starting.
2. Add test data and take a backup; the backup must hold exactly that data, and
   setting names only, never their values.
3. Stop normally and start again; the data must be unchanged.
4. Change the data, force-stop the app right away and start again; the changes
   must still be there.
5. Try to restore two damaged backups; both must be refused and change nothing.
6. Restore the backup; flows, conversations and theme must be back, settings
   keep their values. Back up again.
7. Force-stop the app in the middle of an ordinary backup and, on host
   installations, while a snapshot backup is being downloaded. After the
   restart the data is unchanged, new backups of both kinds are complete and
   changes save at once.
8. Fill the volume to its last byte and change the data. The app must keep
   running and answering; a change it confirmed must be kept, any other part
   must show its old or its new value and nothing else may change. Once the
   space is freed, changes must save again within a minute, without a restart,
   and survive a forced stop.
9. Set up a schedule that runs every five seconds, a switched-off schedule and
   two runs waiting for approval (a local stand-in model and stand-in MCP tool,
   no real provider). Force-stop the app and start it again without opening
   it: the schedule must run again on its own. Both approvals must still wait,
   approving runs the tool exactly once, approving again is refused, denying
   runs nothing, the switched-off schedule never runs and every schedule run
   matches exactly one model call.
10. npm package and Windows installer only: add a local program (stdio) MCP
    server and call its tool. Add an MCP server behind a local OAuth
    authorization server (`scripts/mcp-oauth-reference-server.mjs`, built from
    the official MCP SDK's handlers), sign in through FLUJO's own routes and
    redirect, and use it after its access token expired. Restart; it must still
    work with no new consent, and resetting the sign-in must revoke the grant.
11. Stop normally; the app must end and free its port.

With `--from npm:previous` (or `--from image:...` for Docker) the release before
the one under test starts first, writes the test data and takes the backup. The
release under test must then open that data folder, show the same data and
restore the older backup. `npm:previous` is the newest published release older
than the one under test, so every release is checked as an upgrade from the one
before it, also when it is on npm already. Checks of main use `npm:latest`: the
last release, upgraded to the code that will follow it.

What these checks do not cover: the test data is one flow, one finished
conversation, the theme and one non-secret setting, plus the stand-in schedule
and approvals; no real provider, account or secret is used. The Docker image
runs no MCP checks, because a container starts local program servers only
after the owner approves them. A forced stop is not a power cut. On Windows a
console program has no gentle stop signal, so a normal stop there also ends
the process tree. A container accepts snapshot backups only from inside
itself, so there the forced stop hits an ordinary backup only. A
whole-workspace snapshot also carries every configured MCP server; a fresh
installation's bundled servers do not allow that, so the check snapshots the
test flow.

The small volume needs root or passwordless `sudo` on Linux (as on CI runners)
or an administrator shell on Windows; on macOS nothing extra. Run the same
checks on your own machine, for example against a Linux installation made by
`scripts/install.sh`:

```sh
node scripts/packaged-acceptance.mjs --form checkout --app-root "$HOME/FLUJO" --from npm:previous --report "$HOME/flujo-acceptance.json"
```

The [operator runbook](operator-runbook.md) is followed word for word by
`scripts/operator-runbook.mjs` in `verify-full.yml` (Linux with bash, Windows
with PowerShell 7) and before every npm release. It fails when a documented
step is missing, out of order, uses a setting no step sets, or does not do what
the page says.

The Windows installers (`flujo-setup.exe`, `scripts/install.ps1`) install the
ready-made npm package into `app\` and download no source code. New
installations from `scripts/install.sh` download
only the chosen version (a partial clone) and leave out the website folder
`githubpages/`, which is mostly video and audio. The app only builds in
`githubpages/oauth/client-metadata.json`, which is kept; the Docker image leaves
out the same files. This cuts the first download from roughly 370 MB to roughly
30 MB. Run `git sparse-checkout disable` in the installation folder to get the
website files back. Git older than 2.25 still downloads the full history.

## Acceptance record for #570

The source operations recovery drill
provides integrated built-app evidence for provider-reported 408/429/400 errors,
explicit retry, expired owner access, retained approval, graceful restart and
generation-bound Bash teardown. Restart can invalidate a pending tool binding:
retain its run/approval, let the model propose a fresh current tool call and make
an explicit decision on that proposal. The stale call must not execute. This
source drill records actual counted effects and keeps the broader acceptance
below open.

The complete installation source restore drill
verifies a stopped encrypted full-root capture with separate owner/key/session
material, original-path publication, missing/mismatched protection refusal,
retained session decisions and one explicit retry using the restored credential.
Missing configured owner policy refuses startup; restore or repair that private
policy with an active credential before restarting. Changing network exposure
does not repair configured owner authority. This regular-file source fixture
does not qualify an installed artifact or an upgrade/rollback.

The independent automated source operator drill
consumes exact 3.46.2 and 3.46.3 source builds through their normal Windows
launcher. It verifies USER-encrypted profile startup, failed-job diagnosis,
stopped complete backup, same-root upgrade, candidate restore and compatible
baseline snapshot rollback. Original Next and launcher exits are observed;
Windows termination is forced. Its provider ledger preserves the post-backup
effect even when rollback restores older run history. The rollback retry is a
separate explicit action: restoring files does not reverse external effects or
retain changes made after the selected backup. Published packages, installers,
Linux/container profiles and the remaining integrated criteria remain separate.

The independent operator is automated: `scripts/operator-runbook.mjs` follows
the published [operator runbook](operator-runbook.md) word for word on a fresh
account (empty home, npm cache and data folder). It installs the previous
release, finds a seeded failed job, backs up, upgrades to the release under
test and restores, on Linux and Windows in `verify-full.yml` and before every
npm release, and fails when a documented step is missing or wrong. Its report
is kept with the packaged acceptance report. Disposable fixtures (the failed
job's stand-in model, the test data) stay labeled as fixtures. The Community
installed-baseline harness is baseline-only until it observes both the agreed
older release and the integrated candidate.

For each run retain source/CLI pins, artifact digest/SRI, OS/runtime, mount and
authority profile, fixture vs original-work labels, exit codes, report/log hashes
and all limits. Include kill/restart, stale owner/worker epoch, timeout/429/400,
disk full, interrupted migration, invalid snapshot, expired authentication and
pending approval. Keep process-exit and isolated-runtime removal facts distinct.
Qualification must show only explicitly opted-in local recurring work recovers,
copied schedules remain inert, and uncertain old work cannot be replaced.

Issue closure and the A- grade remain with the accepted #564 rubric and independent
reviewer. This runbook and source tests provide no live model/account/spend authority.
