# Optional MCP source review

Under **Apps → Add an app**, opening an app with a GitHub repository or pasting a GitHub link shows **Check its code first → Check the source text for risks**, and review runs only after clicking **Check the source text**. It does not install or start the server, call a model, check the trust checkbox, or grant execution capabilities. Closing the dialog, changing repositories or workspaces, or selecting Cancel discards the pending result.

The report names the captured public GitHub commit, content digest, file count and source bytes. Inspect its findings and coverage limits before deciding whether to trust a server. A low score is not an installation approval. Registry packages, their downloaded dependencies, hosted endpoints and later revisions may contain different bytes.

## Prepare the check

The check runs in Docker with Linux containers. The panel says what this machine has:

- **Docker is not installed** or **not running**: the source cannot be checked here. The app can be connected without the check.
- **Docker is ready**: click **Prepare the check** once. FLUJO builds the checking program from the pinned `docker/skillspector.Dockerfile` it ships with and shows the progress. This takes a few minutes and goes on when you leave the page. If it fails, the panel shows what Docker said, and you can try again.
- Afterwards the panel offers **Check the source text**.

Docker gets only that one file. The image is called `flujo-skillspector:2.12.0`; every review verifies its labels and entry point and then runs its exact image ID.

## Set by the administrator

A server can bring its own copy of the pinned image. FLUJO's application Python 3.11 cannot run SkillSpector 2.12.0, which requires Python 3.12–3.14; a separate scanner image leaves the application dependency graph unchanged.

```sh
docker build --file docker/skillspector.Dockerfile --tag flujo-skillspector:2.12.0 .
docker image inspect --format '{{.Id}}' flujo-skillspector:2.12.0
```

Set `FLUJO_SKILLSPECTOR_IMAGE` to that **full local `sha256:…` configuration ID** where FLUJO is started; it wins over the image prepared in the app. In this variable a mutable tag is refused, and so is a missing or different image. Review never pulls images or installs software. The build fetches NVIDIA's immutable source archive and release wheel, checks both SHA256 hashes, uses the upstream frozen `uv.lock` graph, and refuses source-distribution dependency builds. Python and uv builder images are digest-pinned. Keep the local image until all reviews using it have finished.

Run the local engine acceptance separately from CI (Node 22.23.4+ within 22.x, or 24.22.1+ within 24.x):

```sh
node --experimental-strip-types scripts/smoke-skillspector.mjs sha256:YOUR_FULL_LOCAL_IMAGE_ID
```

This exercises the actual NVIDIA clean/poisoned fixtures, a threat outside the README, ordinary MCP source without a skill manifest, offline dependency lookup, live container restrictions, cancellation and cleanup. It makes no model calls. Qualification downloads the fixed upstream test fixtures; application scans fetch only the requested public GitHub source.

The FLUJO process must be able to reach the operator's Docker daemon. A standard application container without Docker access says that Docker is missing. This feature does not mount or expose a Docker socket automatically; Docker access is an operator trust decision. Do not expose an unauthenticated remote daemon to enable it.

## What is inspected

FLUJO resolves HEAD once, or accepts a complete commit SHA, and asks the public GitHub API for the list of that commit's files. The files themselves come as one archive, so a project with hundreds of files needs three requests. Files that the archive leaves out or changes are asked for one by one, at most 20. No credentials are sent, and a redirect is followed only to a renamed project inside GitHub's API. Every file is checked against its Git content hash, and a deterministic SHA256 digest of paths, sizes and bytes is recorded. It never uses Git hooks, filters, lifecycle scripts, dependency installers, or candidate entry points. It does not synthesize a `SKILL.md` for an ordinary MCP repository.

The limits are those of the scanner: 10,000 files, 8 MiB per file and 64 MiB in total. Links, submodules, Git LFS files, larger files and names that do not work everywhere are left out. The result then counts as incomplete and names every group under **What could not be checked**. Private repositories and arbitrary hosted URLs/runners are unsupported. GitHub answers 60 requests an hour to a computer that is not signed in; when they are used up, the panel says from when the check works again. No owner or GitHub token is sent as a fallback.

The source is copied into a fresh, labeled Docker volume through a never-started staging container. Only that volume is mounted in the actual scanner, read-only at `/input`. There are no host bind mounts, application data mounts, provider credentials, public ports or network access. The scanner runs as UID/GID 1000 with a read-only root, init, dropped capabilities, no new privileges, 64 PIDs, 1 GiB memory, one CPU and a 64 MiB temporary filesystem. Its CLI uses `--no-llm --format json --fail-on-incomplete`; it may take up to 15 minutes and has bounded output. When the time is up, the panel shows what was found so far and how many files were not read to the end. One check runs at a time for all workspaces; the next one waits for its turn. Cancellation retains that turn until owned cleanup settles.

Only newly created containers/volumes matching the fresh ownership label and configured image are removed. Lost create replies trigger guarded lookup. Cleanup failure makes the review unavailable; it is not converted into a successful report. If the application or Docker daemon dies, an operator may need to inspect residual `flujo-security-review-*` resources and their `org.flujo.security-review.owner` labels before removing them. Never bulk-remove foreign resources based only on a name prefix.

## Interpreting results

This integration uses static analysis only. Semantic model passes are disabled. OSV live dependency queries cannot run with the scanner network disabled; fallback findings and coverage warnings remain visible. Missing `SKILL.md` metadata prevents some manifest-based MCP checks. Excluded files, analyzer states, inspection exceptions and suppressed findings remain explicit. This does not establish complete CVE coverage or discover a running server's tools and permissions.

Valid CLI exit 1 may contain important findings or incomplete coverage and is retained. Execution failure, timeout, incompatible version, malformed/oversized report and cleanup failure produce unavailable/cancelled results. The UI displays findings as text, never executable HTML or instructions. Reports are not saved or reused across sources, workspaces or scanner configurations, and no report is accepted as installation consent.

The current engine is NVIDIA SkillSpector v2.12.0, revision `c7958a3268d9498644b22edb75d0f051bbc8cbfc`: [upstream release](https://github.com/NVIDIA/SkillSpector/releases/tag/v2.12.0). See [Optional AI assessment of MCP repositories](mcp-model-risk-assessment.md) for the separate configured-model risk assessment offered alongside it.
