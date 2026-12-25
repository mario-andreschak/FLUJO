# Scorecard status (epic #563)

Checked on **2026-11-25** against the source on `main` at `32890f24` (version
3.48.10, the latest published release) plus the issue-cleanup branch. The goal of
[epic #563](https://github.com/mario-andreschak/FLUJO/issues/563) is an
independent A− or better on all nine rows of the external audit.

This page awards no grade. It lists what exists in the code today, what is still
missing for A−, and which issue owns each missing piece. Grades come from the
[release reassessment](independent-reassessment.md) (#578), which now runs after
every release and judges each row against the
[scorecard foundation contract](scorecard-foundation.md). Its latest result
(2026-11-28, release 3.48.10): 0 of 9 rows at A−; the grades and reasons are on
that page.

## Summary

| Row | Audit grade | Still missing for A− | Owner | Can automation finish it? |
| --- | --- | --- | --- | --- |
| Idea / product fit | A− | Proof that people other than the author use it again and again | [#577](https://github.com/mario-andreschak/FLUJO/issues/577), [#572](https://github.com/mario-andreschak/FLUJO/issues/572) | No: needs real users |
| Feature surface | A− | The main journeys checked on the shipped installers, not only on source | [#572](https://github.com/mario-andreschak/FLUJO/issues/572), [#570](https://github.com/mario-andreschak/FLUJO/issues/570), [#578](https://github.com/mario-andreschak/FLUJO/issues/578) | Mostly yes |
| Engineering discipline | B+ | Merge rules that block failing changes; 70 open code-scanning alerts; 6 open dependency alerts; a backup security responder | [#565](https://github.com/mario-andreschak/FLUJO/issues/565), [#576](https://github.com/mario-andreschak/FLUJO/issues/576) | Partly: Mario chose fast merges over merge rules, so release gates do that job; Mario is the named security owner; a backup needs a second person |
| Code health | B− | The four biggest files keep growing; 802 listed lint exceptions; a second person who can change the core | [#571](https://github.com/mario-andreschak/FLUJO/issues/571), [#1423](https://github.com/mario-andreschak/FLUJO/issues/1423), [#661](https://github.com/mario-andreschak/FLUJO/issues/661) | Splitting yes; the second person no |
| Security | C+ | Credentials and login are protected only if the owner opts in; shared use is not isolated; scanner alerts in MCP code; no outside security review | **No owner** for the defaults (see below), [#565](https://github.com/mario-andreschak/FLUJO/issues/565), [#573](https://github.com/mario-andreschak/FLUJO/issues/573)–[#575](https://github.com/mario-andreschak/FLUJO/issues/575), [#578](https://github.com/mario-andreschak/FLUJO/issues/578) | Mostly yes, except the outside review |
| Maturity / stability | C | Long real-model runs; installed restart and backup checks; experimental features still experimental; open bug reports | [#570](https://github.com/mario-andreschak/FLUJO/issues/570), [#578](https://github.com/mario-andreschak/FLUJO/issues/578), single bug issues | Yes, but long runs need elapsed time and a provider budget |
| Community / bus factor | D | Two more human maintainers; three or more outside contributors over 90 days | [#576](https://github.com/mario-andreschak/FLUJO/issues/576), [#577](https://github.com/mario-andreschak/FLUJO/issues/577), [#661](https://github.com/mario-andreschak/FLUJO/issues/661) | No: needs people |
| Docs honesty | A | Keep README, status, security and changelog in step with the code; the reassessment found two limits not shown in 3.48.10 (fixed on the cleanup branch, now checked in CI) | [#565](https://github.com/mario-andreschak/FLUJO/issues/565), [#578](https://github.com/mario-andreschak/FLUJO/issues/578) | Yes |
| Production readiness | C− | Installed operation checked on each install method; multi-user and team isolation | [#570](https://github.com/mario-andreschak/FLUJO/issues/570), [#573](https://github.com/mario-andreschak/FLUJO/issues/573)–[#575](https://github.com/mario-andreschak/FLUJO/issues/575) under deferred [#212](https://github.com/mario-andreschak/FLUJO/issues/212) | Mostly yes, but #212 is deferred by the owner |

**Honest overall picture:** no row that started below A− can be shown at A−
today. Three rows (community, product fit and the outside reviews) depend on
people, not code. The rows that started at A− or A can drop if their evidence is
not kept current.

## Row by row

### Idea / product fit (A−)

- **Delivered since the audit:** MCP stays the centre of the product. A
  product-fit pilot kit exists: [tasks and consent](../pilots/product-fit/README.md)
  and `scripts/product-fit-pilot/`. The first-use navigation was repaired in
  PR #1128 (part of #572). On the cleanup branch (#577): a plain-language
  [pilot kit](../pilots/product-fit/start-here.md) (who to invite, invitation,
  consent note, tester guide, weekly form, tracking sheets) and a diagnostic
  report testers create in Settings and share by hand.
- **Missing:** the targets in the contract: ten independent people using FLUJO
  weekly for eight weeks, and eight of ten new users finishing a first
  model-plus-MCP run within 15 minutes. No pilot has started. #577 was deferred on
  2026-10-08 and later reopened.

### Feature surface (A−)

- **Delivered:** every feature the audit listed is still present. Added since:
  owner login, container-isolated MCP servers, MCP security review (#101, #527),
  worker mode, Meetings and Waves (experimental). Tool tester fixes #517 and #526
  are closed.
- **Missing:** a recorded run of the main journeys (model, MCP server, agent,
  debugger, approval, OpenAI and MCP endpoints) on the shipped npm package,
  Windows installer and Docker image. Source tests do not prove the installers.
  The `npm run drive` tool and the [feature map](../feature-map/) can script this.

### Engineering discipline (B+)

- **Delivered:** [SECURITY.md](../../SECURITY.md) with private vulnerability
  reporting switched on; `.github/CODEOWNERS`; verify workflows; release
  provenance guides ([verification](../engineering-verification.md),
  [release distribution](../release-distribution-verification.md)); custom lint
  rules with a shrink-only exception list (#1426); a feature map and a
  verification skill (#1428); an import boundary test. About 1,380 test files.
- **Missing:**
  - Merge rules on `main` require a pull request and resolved review threads,
    but **zero approvals and no required checks**. On 2026-10-04 the rules held 13
    required checks and one approval; they were relaxed later to match the
    owner's "merge without waiting for CI" policy. A reviewer will see that a red
    build does not block a merge.
  - **70 open code-scanning alerts** on `main` (3 critical, 28 high, 39 medium).
    On the cleanup branch (#565) every one has a fix or a written, expiring
    reason in [alert-triage.json](../security/alert-triage.json), checked by
    `npm run check:security-response`. Fixed in code: the two critical Docker
    launch alerts are narrowed to the Docker program, the critical package
    install alert now runs only the commands the person reviewed, plus one
    property-name alert and one real bug (an escape that did nothing). The
    other alerts are false positives, by design, or development scripts that
    are not shipped. CodeQL may keep reporting the three critical data flows,
    because running reviewed commands is the feature.
  - **6 open dependency alerts**: the five `hono` alerts are fixed on the cleanup
    branch (4.13.18). The `minimatch` alert (development only) waits for a Jest
    release on glob 14; forcing it could break the test runner.
  - Response targets are written in SECURITY.md and Mario is named there as
    security owner (2026-11-28). No backup responder exists yet.

### Code health (B−)

- **Delivered:** the import boundary test for `backend`, `frontend` and
  `shared`; lint rules against blocking file calls, raw timers and double casts;
  the lint exception ratchet; module and ordering contracts in
  [execution module boundaries](../architecture/execution-module-boundaries.md).
- **Missing:** the hot spots named in #571 grew instead of shrinking. Line counts
  at planning (2026-10-03) → today:

  | File | Then | Now |
  | --- | --- | --- |
  | `src/backend/execution/flow/runFlow.ts` | ~3,540 | 3,852 |
  | `src/backend/execution/flow/handlers/ModelHandler.ts` | ~4,375 | 5,167 |
  | `src/backend/services/mcp/index.ts` | ~3,577 | 4,144 |
  | `src/frontend/components/Chat/index.tsx` (gone since the chat page in `src/frontend/chat`) | not measured | 6,440 |

  `eslint-suppressions.json` lists 802 exceptions in 261 files (#1423). GitHub
  reports the repository at about 300 MB (the audit said about 120 MB); the
  checked-out files are 185 MB, of which 80 MB is one website video. The
  maintenance exercise (#661) was done on 2026-11-28 by an AI agent that did not
  write the split, because the owner decided nobody does it by hand
  ([report](../architecture/maintenance-exercise-661.md)). It fixed the gaps it
  found; it does not count as a second human maintainer.

### Security (C+)

- **Delivered:** owner login, browser sessions, scoped API access and first-owner
  pairing (#566); Network and Public modes refuse to start without an owner login;
  passphrase and operator-file encryption with checked migration of old records
  (#567); container-isolated MCP servers and owner consent before host launches
  (#568); SECURITY.md and private reporting.
- **Missing:**
  - **Defaults (no owner issue).** A fresh local install still has no login on
    `localhost`, and it still wraps the credential key with the public default
    password unless the owner sets a passphrase
    ([private encryption profiles](../security/private-encryption-profiles-v1.md)).
    Anyone who copies the data folder can read the saved credentials. Turning
    on login takes a command-line tool and four environment variables
    ([first-owner pairing](../security/first-owner-pairing-v1.md)), so few users
    will do it. #566 and #567 are closed, so nobody owns changing these defaults.
  - Multi-user isolation (#573–#575 under #212, deferred by the owner).
  - The critical and high code-scanning alerts in MCP code are fixed or have a
    written reason on the cleanup branch (#565); they stay open on GitHub until
    that branch reaches `main` and is scanned.
  - An outside security review of an installed release (#578).

### Maturity / stability (C)

- **Delivered:** the heap out-of-memory crash #520 is closed, with memory bounds
  from #569. #515, #517, #526, worker restart recovery #553 and shutdown receipts
  #547 are closed. Persona acceptance issues #505, #435 and #418 are closed. The
  README no longer opens with "too complicated?".
- **Missing:** Personas, Meetings and Waves are still marked experimental (an
  honest label). No multi-day run with a real model exists; the contract's spend
  limit for such runs is currently zero. Restart, backup and restore are not yet
  checked on installed profiles (#570). Several bug reports are open (for example
  #1419, #1389, #1368, #1350, #757); none is marked critical.

### Community / bus factor (D)

- **Delivered:** [CONTRIBUTING.md](../../CONTRIBUTING.md), a
  [maintainer and succession plan](../contributing/maintainership.md), a starter
  backlog, a task map and a maintainer drill.
- **Today's numbers:** since 2026-08-25 the commits (merges left out) are 1,124
  from `flujo-app`, 128 from the `FLUJO` bot, 73 from Dependabot, 6 from
  `Flujo Agent`, 5 from Mario and 1 from one outside person. Of the 420 pull
  requests merged in that time, 349 came from `flujo-app`, 70 from Dependabot
  and 1 from that outside person. 674 stars,
  92 forks, 6 watchers. No account or duty in the maintainer access table has a
  backup person. On the cleanup branch (#576): the contributor guide was walked through on
  Windows and fixed, the five starter issues (#1438–#1442) were finished at the
  owner's request so none is open, and
  the [maintainership basics](../contributing/maintainership.md) are a draft
  waiting for Mario's decisions.
- **Missing:** two more human maintainers and three or more outside contributors
  over 90 days. Automation cannot supply these.

### Docs honesty (A)

- **Delivered:** [project status](../project-status.md) names experimental
  features and limits; the foundation contract separates definitions from
  results; this page.
- **Delivered on the cleanup branch (#578):** [release evidence](release-evidence/README.md)
  for 3.48.10, the latest release. One page ties the release to its commit and
  tree, CI and test counts, signed npm, image and installer builds, SBOMs and
  the alerts open at release. `npm run evidence:release` collects it; a test
  rebuilds the page from the saved answers, so it cannot be edited by hand.
  Gaps it shows for 3.48.10: the SBOM was not attached to the release page,
  the full checks and the clean-Windows first-launch job did not run, and the
  installer workflow has no code-signing step.
- **Reassessed on 2026-11-28 (#578):** the [release reassessment](independent-reassessment.md)
  found that 3.48.10's project status page did not mark Meetings and Waves as
  experimental and its README never said shared or team use is not supported.
  Both are fixed on the cleanup branch, and `npm run check:docs-claims` (run in CI)
  now fails on a missing limit, a "production-ready" style claim or a feature
  dropped from the README. SECURITY.md was corrected on the cleanup branch (#565).
  This row drops if pages go stale, so refresh this page whenever a child issue
  changes state.

### Production readiness (C−)

- **Delivered:** a Docker image with an owner-aware health check (#994, #997),
  worker mode with its own login, a
  [backup, upgrade and restore guide](../operations/production-operations.md),
  and a Windows upgrade and rollback drill on source builds (#1151).
- **Missing:** the same checks on the npm package, the Windows installer, Linux
  and the container (#570). On the cleanup branch one harness now runs backup,
  restart, upgrade and restore checks on the npm package (Linux and Windows),
  the Windows installer and the Docker image in CI; its first CI runs and runs
  on real installed machines are still pending. Multi-user and team isolation (#573–#575): without it
  the audit's "not a multi-user system" still holds. #212 is deferred by the
  owner, so this row cannot reach A− for shared use until that changes.

## Gaps no child issue covered

| Gap | Action |
| --- | --- |
| `scripts/flujo-drive.mjs` kept its state file in the shared temp folder, and `stop` deleted whatever folder that file named | Fixed on the cleanup branch: state and evidence now live in the user's own cache folder, and `stop` only deletes a data folder the tool created. Three high scanner alerts go away. |
| Credentials and login are protected only when the owner opts in | Needs a new issue: protect the credential key with the operating system's per-user store by default (Windows DPAPI, macOS Keychain, a private key file outside the data folder on Linux), migrate existing installs with a backup, let the owner turn on login from Settings instead of environment variables, and consider login by default for new installs. |
| The four hot-spot files grow with each feature | Suggested for #571: a size ratchet like the lint ratchet, added once parallel work has landed. |
| Shell installers clone the full history, including an 80 MB website video | Fixed on the cleanup branch (#570): new installs use a partial clone and leave the website folder out, about 30 MB instead of about 370 MB. The video itself stays where the website needs it. |

## What only people can do

- [x] Decide whether `main` should require passing checks before a merge: decided
      on 2026-11-28 to keep fast merges without required checks. Release gates refuse
      any release whose exact commit did not pass verification. The ruleset and the
      trade-off stay in [main merge rules](../security/main-merge-rules.md) (#565).
- [x] Name a security owner: Mario, in SECURITY.md (2026-11-28, #565).
- [ ] Name a backup security responder besides Mario (#576).
- [ ] Find two more human maintainers and outside contributors (#576).
- [ ] Run the product-fit pilot with real users (#577).
- [x] Maintenance exercise (#661): done on 2026-11-28 by an AI agent, as the
      owner decided; see the [report](../architecture/maintenance-exercise-661.md).
- [x] Regrade one exact release (#578): done automatically after every release by
      `release-evidence.yml`; the [release reassessment](independent-reassessment.md)
      has the latest grades. An outside person may still add a report there.
- [ ] Decide whether shared or team use (#212) stays deferred. While it does, the
      production-readiness row can only be graded for single-owner use.

## Refresh this page

```sh
gh api repos/mario-andreschak/FLUJO --jq '{stars:.stargazers_count,forks:.forks_count,watchers:.subscribers_count}'
gh api repos/mario-andreschak/FLUJO/rules/branches/main
gh api "repos/mario-andreschak/FLUJO/code-scanning/alerts?state=open&per_page=100" --jq 'group_by(.rule.security_severity_level)|map({severity:.[0].rule.security_severity_level,count:length})'
gh api "repos/mario-andreschak/FLUJO/dependabot/alerts?state=open" --jq 'length'
git log --since=<date> --no-merges --format=%an | sort | uniq -c | sort -rn
wc -l src/backend/execution/flow/runFlow.ts src/backend/execution/flow/handlers/ModelHandler.ts src/backend/services/mcp/index.ts
```
