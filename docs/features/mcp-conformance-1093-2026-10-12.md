# MCP conformance adapter qualification — October 12, 2026

Scope: existing [#1093](https://github.com/mario-andreschak/FLUJO/issues/1093) and
[#1050](https://github.com/mario-andreschak/FLUJO/issues/1050). Base faaf86c54cc1bec42d8b614f886e7c4a6a6b242b,
FLUJO 3.46.3, Windows x64, Node 22.23.3, SDK 1.32.1 / split SDK 2.3.1,
Tasks 0.2.2 / Apps 2.0.3. No dependency or protocol-wire upgrade is part of this batch.
Local command results and exact candidate revision are recorded in the delivery PR
and lane08 handover. Source/fixture evidence is distinct from release qualification.

## Adapter repairs

| Finding | Corrected source behavior | Focused evidence |
| --- | --- | --- |
| AUTH-1/2 | Bind discovery/expected issuer to the nonce; compare `iss` exactly before errors or exchange; require it when RFC9207 support is advertised. Pin original discovery during exchange. Preserve OIDC extra metadata before SDK parsing. | GET/POST mismatch, missing/optional/exact issuer and zero exchange assertions; retained issuer-bound credential regressions. |
| AUTH-3 | DCR includes native application type for loopback callbacks, web for hosted callbacks. Existing encrypted credentials and issuer binding remain. | Provider metadata and issuer-bound SDK discovery/refresh fixtures. Genuine provider exchange remains release pre-flight. |
| SAMPLE-1 | Minimum of requested/policy/model token caps; length completion maps to `maxTokens`. Refuse CLI/fallback models that cannot enforce an output-token bound. | Adapter request capture at 16/32 tokens and stricter 8-token policy; refusal before key/provider use. Eight actual built-app OpenRouter Free Responses cases now verify live bounds and stop reasons through legacy and modern MCP; see the sampling receipt below. |
| ARGS-1 | Preserve explicit null, omit undefined object members, reject non-JSON/accessor/cyclic/sparse-array data without guessed defaults. | Nested/null/prototype-sensitive key fixtures. |
| ERR-1 | Preserve SDK1/split-SDK/extension JSON-RPC code/data. Recognize local request timers separately; keep operational `isError` results. | Equivalent errors, proxy error propagation and timeout regressions. |
| TASK-1 | Bounded initial MRTR to immediate result or task, exact opaque state, fresh IDs, attended input, cancellation and no ambiguous retry. | Actual split-SDK negotiation and native Node ESM coexistence; input-to-immediate/task and abort fixtures. |
| TASK-2/3 | Schema parameter headers with safe encoding; JSON output validation on immediate/completed/restarted task results. | Header option capture, scalar/array/object schema cases, terminal bookkeeping/restart and existing generation regressions. Real localhost strict reference HTTP now confirms required method/name and encoded parameter framing; missing/mismatched headers reject 400/-32020 before effects. |
| LIST-1 | Complete resources/templates/prompts catalogs across opaque/empty pages; repeated cursors/page cap fail. Explicit proxy catalog cursors return one page with continuation. | Catalog and transparent proxy fixtures; existing complete tool discovery retained. |
| EVENTS-1 | Split-SDK catalog options open acknowledged modern listen streams and invalidate caches. URI-specific resource listens deduplicate and retire with their generation. | Filter/deduplication/late acknowledgment/retirement fixtures, plus actual production localhost HTTP acceptance in both SDK generations. The subscription receipt below records cache invalidation, correlated updates, reconnect and teardown. Hosted/multi-process profiles are not inferred. |
| CANCEL-1 | Ordinary route/proxy carries abort and correlated progress. SDK/raw dispatch has no time limit by default; a finite timeout chosen for a step measures silence and progress restarts it. | Route/proxy signal assertions and existing SDK timeout checks. Downstream real effects cease only to the extent the provider supports cancellation. |

## Supported deployment boundaries

| Surface | Protocol/transport | Extensions and qualification boundary |
| --- | --- | --- |
| Default SDK1 client | Legacy stdio, SSE, Streamable HTTP, application WebSocket | Retained legacy negotiation; full catalogs, trust policies and optional Apps/Skills. Not a 2026-07-28 claim. |
| Negotiating client | HTTP auto discovery with specified legacy fallback; stdio deliberately legacy | Modern remote Tasks are separately gated; roots/sampling deprecated but retained; Skills and Apps only per-server opt-in. Modern-only stdio is deliberately unsupported until process-owned lifecycle qualification. |
| Bundled standalone servers | Existing SDK1/process-owned profiles | This batch changes no native Source, package runner, consent or execution authority. Lane04/#905 owns that integration. Installed artifacts require release proof. |
| Flows ingress | Legacy synchronous route; strict modern HTTP when the newer protocol or Tasks serving is enabled | Modern routing headers are mandatory. Core serving does not require optional Tasks. Explicit owner bearer/workspace admission and per-task policy remain. |
| Per-server proxy | Legacy sessionless HTTP | Tools/resources/templates/Apps/Skills forwarding, complete default inventories and explicit catalog cursors. No advertised modern/Tasks serving; no blanket modern conformance. |
| Skills | Final SEP-2640 transport shapes under local opt-in, both client generations | Direct URI retrieval, SHA256/frontmatter verification, 512 files/16MiB, scoped consent retained. Dynamic skills and unsupported URI shapes remain explicit host restrictions. Nested supporting files do not inherit activation authority. |
| Apps | 2026-01-26 wire on Apps 2.0.3 | Outer separate-origin iframe has `allow-scripts allow-same-origin`; inner permissions/CSP remain consented. The October 15 source-production Tool Tester profile qualifies SDK1 desktop and SDK2 phone origin/CSP/consent/teardown, exact ports and runtime restart recovery. Other embeddings and hosted/installed profiles are not inferred. |

## Remaining release acceptance

#1093 remains open for genuine OAuth and separate hosted/installed Windows/Linux
and combined release qualification. The focused source-production sampling,
subscription and Tool Tester browser checks below retain their measured scope;
they are no longer wholly unperformed acceptance. Installed and combined checks
belong to release pre-flight under the current pause. Existing #404 evidence stays credited only for
unchanged inputs; changed adapter inputs require applicable requalification. CIMD is
recommended optional interoperability work, not a mandatory core closure gate.

#1050 remains open. Its preserved first private-set read refusal has no causal
phase/role/errno/cancellation record. Later aborted executable inspection does not
establish the first cause. The genuinely protected Windows installed pass on 63e5a47e
and merged #1056 diagnostics remain valid historical evidence, without claiming a
causal repair. Do not repeat that expensive install without a release candidate/new
relevant failure. The next refusal needs the existing opt-in redacted diagnostics;
never weaken privacy, consent, source-change refusal or deadlines.

Normative references: [authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization),
[sampling](https://modelcontextprotocol.io/specification/2026-07-28/client/sampling),
[MRTR](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr),
[subscriptions](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/patterns/subscriptions.mdx),
[Final Skills](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/b0a66b133ddfaf193a70b526a31bc2aa7172f28a/seps/2640-skills-extension.md).


## Qualified local candidate

Local typecheck/lint and the inspected non-container application build passed after
integrating main faaf86c5. Build identity: `6UU1lU3ueuYbe0h55mQCH`. 18 focused
suites/203 checks passed; affected roots/error serialization and transparent SDK1
cursor/cache checks were rerun and passed (68 and 40 checks respectively).

The actual owned production app completed first workspace setup, connected an actual
SDK1 HTTP reference server, returned complete resources/templates/prompts across an
empty middle page, and preserved null ownerId/message. A continuously progressing
request returned 408 at its total deadline; ordinary and proxy HTTP disconnection
propagated cancellation. Reference server recorded 3 starts, 3 cancellations and 0
completed effects. Separate split-SDK 2.3.1 HTTP negotiation/framing verified correct
method/name/encoded parameter headers, explicit null, array schema validation and
missing/mismatched header rejection with no additional effects. These localhost
reference results are source runtime proof, not installed/provider/browser certification.

Sanitized built-app receipt
and HTTP wire receipt
retain the checked assertions without credentials or fixture paths.

## Built-app Tasks recovery — October 14, 2026

The existing production Tasks smoke now verifies live owner-credential revocation
while an authored Flow is waiting on a loopback provider request and a second task
is waiting on confirmation. The production private-policy writer revokes the
credential atomically. The active request closes, both records fail with
`TASK_AUTH_REVOKED`, both execution leases settle, and private payloads are removed.
Get, update, cancel and new tool calls return HTTP 401. The remaining valid
credential cannot retrieve either task. No confirmation or work is replayed.

The first attempt stopped at the private-file guard: the smoke issuer's policy
file inherited Windows ACLs rather than carrying explicit file protection. The
fixture now issues its policy through the existing private atomic JSON writer;
focused source/compiled-issuer regressions verify private read and revocation.
The failed attempt is retained in the receipt and has no acceptance credit.

The same actual built application also verifies completed encrypted results after
process restart, `TASK_INTERRUPTED` without replay, duplicate confirmation inputs,
decline without generation, cancellation, workspace/credential isolation, and
legacy/disabled-feature behavior. Its sanitized machine receipt is emitted only
after application closure and verified deletion of the owned runtime/authority
directories. See the exact-tree qualification and sanitized protocol statuses.

This advances the local Tasks portion of #1093 using a private loopback model
fixture and zero external provider calls. Genuine provider/OAuth behavior, deployed
subscription correlation, Apps browser behavior and installed Windows/Linux
qualification remain release pre-flight; this source-tree result does not replace
those profiles. Existing unchanged focused regression evidence remains credited.

## Live sampling token bounds — October 14, 2026

The existing sampling implementation is now qualified against genuine OpenRouter
Free inference through the current Responses adapter. The production application
was built from unchanged application inputs at `ed5e573f`; only reusable acceptance
equipment and evidence were added. Both the SDK1 sessionful HTTP reference server
and the split-SDK modern HTTP/MRTR reference server request text sampling through
FLUJO's saved, explicitly enabled server policies.

For each generation, request, policy and saved-model caps independently constrain
generation to 32, 24 and 16 tokens. The relay verifies the actual outbound
`max_output_tokens`; provider-reported output tokens fit each cap. Responses
`incomplete/max_output_tokens` becomes MCP `maxTokens`. A separate short answer
completes naturally and becomes `endTurn`. All eight cases pass. Two HTTP429
responses recover through ordinary retries of `openrouter/free`; ten requests
produce eight successful generations, with no model fallback and reported cost
zero for every successful generation.

The real credential is read from one existing encrypted account using canonical
read-only format functions, held in relay memory, and sent only to the exact
OpenRouter HTTPS endpoint with redirects refused. FLUJO saves only a synthetic
relay credential in a fresh private workspace. The owned application exits and
its private workspace/authority directory is removed before success is emitted.

Four initial equipment attempts wrongly expected Chat Completions, while the
current OpenRouter profile resolves that saved adapter to Responses. The relay
refused them before any external call; all four have zero acceptance credit and
verified private-profile cleanup. The corrected equipment uses the actual
Responses route. No production behavior was changed to satisfy the smoke.

The sanitized exact-tree receipt
records all caps, statuses, provider usage, retry counts, local checks and the
failed equipment attempts. The non-container application build took 329.275s;
the final script lint plus live runtime took 89.521s, measured separately. Prior
focused regressions remain valid for unchanged application inputs. This completes
the missing live sampling token/stop check for this profile. It does not qualify
other providers, sampling with tools, genuine OAuth, deployed subscriptions,
Apps browser behavior or installed artifacts. #1093 remains open for the existing
uncompleted acceptance listed above. No full/remote CI, container/image build,
installed/packed or release suite was run.

## Production HTTP subscription lifecycle — October 14, 2026

EVENTS-1 now passes on an isolated production localhost application connected to
actual SDK1 sessionful HTTP and split-SDK modern HTTP reference servers. Four
authored Flow executions read a bound MCP resource through the real engine. The
only model is a synthetic loopback fixture; there are zero external provider calls.

Both generations deliver catalog changes and subscribed resource contents, then
retire their streams when the server is disabled. Re-enabling a server delivers
one catalog version change, with current tools, prompts, resources and templates.
The modern reference advertises a 60-second private cache: repeated reads prove
the catalogs and resource contents are cached before notifications evict them.
Two reads reuse one URI listen stream; its acknowledgment is first and echoes the
requested filter. Unwatched URIs are excluded. An injected retired URI subscription
ID cannot advance the replacement generation's catalog version. The final modern
bus, modern streams and legacy SSE streams all have zero remaining listeners.

The read-only IPC observer runs only in the smoke child and its private acceptance
workspace; no HTTP inspection route or product behavior is added. Application
closure and private profile removal precede the success receipt. The reusable
command is `node scripts/smoke-mcp-subscriptions.mjs --production`, after the normal
non-container application build, executed through flujo-bash MCP for cleanup.

The exact-tree receipt and sanitized protocol traces
record SDK/runtime versions, filters, acknowledgments, cache assertions and local
validation. This qualifies the source production localhost profile, using reference
servers, for the existing subscription requirement. Hosted/multi-process deployments
are outside this qualification. #1093 remains open for its existing OAuth, Apps
browser and installed release requirements. No full or
remote CI, packed/installed suite, container build or release workflow was run.


## October 15 Apps browser qualification and safe-link repair

APP-1 now has browser evidence for the **source production localhost Tool Tester** profile with the local CSP exception below: SDK1 sessionful HTTP at 1440px and split-SDK modern HTTP at 390px, using Apps 2.0.3, Next 16.4.1, React 19.3.1 and Edge 155.0.4283.45. The actual View waits for initialization, receives input before its result, calls the same-server app-visible tool and reads its resource. Model-only and foreign-server calls stop before effects. A 403 retires the View; ordinary Test tool retry opens a fresh one. A 404 stays recoverable. Separate server identities receive distinct sandbox origins and cannot read the host DOM.

The browser exposed a real safe-link defect: the destination opened with a null opener, but FLUJO returned isError:true because noopener intentionally returns a null WindowProxy. The handler now acknowledges the validated dispatch without misclassifying that null result; URL checks and noopener/noreferrer remain. Both generations verify the opened destination and null opener, reject javascript: links, and verify the downloaded filename and exact contents. Browser popup-blocker detection cannot be inferred from a null handle.

Declared connections work; undeclared-host connection/frame attempts are blocked before their healthy listener receives a request. The existing loopback policy deliberately normalizes declared ports to a hostname-wide grant. The acceptance probe uses localhost as the undeclared hostname while only 127.0.0.1 is granted; exact-port isolation is not claimed. Reserved readiness injection cannot replace the live bridge. Revocation blocks calls before effects, gracefully retires the View, and re-enabling/remounting creates a fresh bridge. Closing with real pending tool work aborts it in both SDK generations; no wait remains. The host fits the recorded phone viewport. No permissive sandbox setting was enabled.

Exact-tree receipt and sanitized browser/protocol observations bind tested tree 8016eaa3da344b9c230f6f994b9cdf28bd5e2fd6, local typecheck/lint/non-container build, 37 focused frame checks, original failing safe-link proof and successful browser/profile cleanup. Zero external provider calls were made. Earlier equipment failures are retained without acceptance credit.

This advances APP-1 for the measured profile, not full conformance or #1093 closure. The stable specification defines CSP entries as origins and forbids loosening. Automatic fixed-port-to-wildcard expansion remains unfinished implementation work under #1093; its repair must preserve the existing ephemeral-port restart regression. Genuine OAuth, hosted/installed Windows/Linux identities and release-level combined qualification also remain open. Chat/canvas-specific embedding, optional per-resource click policy, permissive settings and independent human accessibility are not inferred. No full/remote CI, packed/installed suite, container/image build or release workflow ran.


## October 15 exact-port enforcement and restart recovery

The later #1093 repair supersedes the loopback widening exception described in the
previous entry. Fixed ports remain exact in initialized capabilities, the sandbox
response header and the inner policy. Port wildcards survive only when a resource
explicitly declares them. The existing localhost/network gate, public restrictions,
scheme validation and injection protection remain covered.

**Reload app** provides recovery when an ephemeral runtime moves to a new port.
It completes bounded teardown, cancels pending work, re-reads the current resource
and endpoint, and creates a fresh proxy/View under the same App origin. It never
reruns the opening tool. Loading disables duplicate reloads; a failed read retires
the old View, shows an error, and permits retry. The localized control has a 44px
minimum height; the inline header wraps on narrow screens.

Exact-tree evidence binds the
source and equipment tree, application/dependency hashes and build ID. Nine new
port assertions failed on base 9c1e8d22; the repaired focused batch passes all
117 checks in five suites. Local typecheck/lint and the inspected non-container
five-MCP/Next application build pass (322.020s). The actual production
Tool Tester passes SDK1 sessionful HTTP at 1440px and SDK2 modern HTTP at 390px:
two real runtime listener restarts each, declared fetch/frame/image access,
same-host undeclared/retired-port refusal before listener effects, initialized
policy parity, fresh View identity, unchanged sandbox origin, pending cancellation,
no tool rerun, and failed-read retry. Previous initialization/tool visibility,
resource/link/download, revocation and teardown checks remain in the browser run.
Script lint plus browser runtime measured 32.978s; app,
browser, reference listeners and private profiles close before success. There
were zero external provider calls.

This qualifies the measured source profile. Genuine OAuth and separate hosted/
installed Windows/Linux and combined release qualification remain open; #1093 is
not closed. No full/remote CI, container/image build, installed/packed suite or
release workflow ran. Prior unchanged Skills/Tasks/sampling/subscription evidence
retains its scope.

## Live OAuth registration and callback preparation — October 15, 2026

The actual source-production application now has live provider evidence for the
OAuth preparation path. BankingMCP returns HTTP201 for dynamic registration with
a native loopback client. FLUJO persists the registration and PKCE verifier as
authenticated ciphertext and binds the nonce to the exact discovered issuer,
resource and workspace. An existing manually registered Slack client also reaches
its real consent screen. Its requested scopes fit its previously granted scope
set; old unbound tokens are never copied or stamped. The existing encrypted client
secret is read with canonical format functions, held in memory, and resealed only
inside the disposable application profile. Shared configuration is unchanged.

Eight constructed callback checks per provider pass on the real built routes:
GET/POST code and error issuer mismatch, invalid state, exact-issuer denial and
consumed-state replay. Every case makes zero token requests. Both providers omit
mandatory issuer-response support; the existing required-missing-issuer fixtures
retain their unchanged scope. These constructed callbacks are not provider
responses and do not establish a successful grant.

**The authorization-code exchange and real refresh are still unperformed.**
BankingMCP sign-in completes through the authorized account's existing mailbox
session, but its authorization page requires a Stripe-backed trial that becomes
EUR5/month. No trial, bank connection, consent or payment is submitted. The existing
Slack app is the available alternative. Its Allow button also accepts FLUJO terms;
the current computer-use policy requires action-time user confirmation. The exact
screen and concise permission question are in the current chat. This is the
concrete remaining action, not a claim that routine authentication cannot work.

The sanitized receipt
binds application and equipment hashes, source build ID, protocol statuses and
limits. Both final preparation runs stop deliberately before consent and report
`realProviderAcceptancePassed: false`; their apps and private profiles close
before preparation success. A focused cryptographic/private-file regression
verifies retention of a future real grant under the existing recovery key before
temporary-profile cleanup, including opaque fields and issuer/workspace/purpose
refusal. An earlier equipment-only encrypted-secret mismatch receives no
acceptance credit and made zero registration/token requests.

Local typecheck, whole-source/final-equipment lint and the inspected non-container
application build pass; the build takes 329.263s. The frozen BankingMCP and Slack
preparation runs take 6.547s and 6.858s separately. Application and dependency
inputs remain those of main 984c17a5. Zero model calls, remote/full CI, container
builds or installed/release qualification are performed. #1093 remains open.

## November 25, 2026 recheck against the current specification

The audit was checked again against today's code, the 2026-07-28 specification
(still the latest release) and the official SDKs. Dependencies now: SDK 1.32.2,
split client/server/core 2.4.0 (one shared core copy instead of three), Apps
2.0.4, Tasks 0.2.2. These changes sit on the `wip-cleanup` bundle, not yet in a
release.

### Audit checklist

| Audit item | Status | Proof |
| --- | --- | --- |
| OAuth: remember the expected issuer with the sign-in | Fixed earlier | `oauth.ts` `state()`; `oauthIssuerCallback.test.ts` |
| OAuth: compare `iss` exactly before codes or errors; refuse a missing `iss` when advertised (GET and POST) | Fixed earlier | `api/oauth/callback/route.ts`; `oauthIssuerCallback.test.ts` |
| OAuth: `application_type` in registration | Fixed earlier | `oauth.ts`; `oauthIssuerCallback.test.ts` |
| OAuth: client ID metadata documents (CIMD) | Fixed earlier (#1186) | `oauthCimd.test.ts` |
| OAuth: "Authenticate" reads the server's 401 challenge first (metadata address and scopes) | **Fixed now** | `startOAuthAuthorization`; `oauthAuthorizationConformance.test.ts`, `oauthIssuerRecoveryRoute.test.ts` |
| OAuth: no made-up `read` scope when the server names none | **Fixed now** | `configuredOAuthScope`; `oauthAuthorizationConformance.test.ts` (both SDKs) |
| OAuth: step-up asks again for scopes the same server already granted | **Fixed now** | `redirectToAuthorization`; same test |
| OAuth: refuse to start sign-in unless the server lists S256 PKCE (refresh of an existing grant still works) | **Fixed now** | `state()`; same test |
| OAuth: servers without protected resource metadata whose issuer is the bare origin | **Fixed now** (was refused as an issuer mismatch) | `issuerMatchesDiscovery`; same test |
| OAuth: `resource` in authorization, code and refresh requests | Checked (SDK behaviour, now locked by a test) | same test |
| OAuth: discovery order (path metadata, then root; OAuth then OpenID) | SDK already correct; the capability preview probe **fixed now** | `oauthProbe.ts`; `oauthProbe.test.ts` |
| OAuth: real code exchange and refresh (formerly "needs a third-party provider") | **Fixed and tested on November 27** without a person: a local authorization server from the official SDK handlers, plus the official conformance suite | `oauthReferenceServer.test.ts`, `mcpClientConformance.test.ts`; see the November 27 section |
| Sampling: requested, policy and model token caps; real stop reason | Fixed earlier (#1119, live check #1157) | `sampling.test.ts` |
| Sampling/elicitation: v2 handlers keep request context | Fixed earlier | `negotiatingClient.ts` |
| Errors: same codes and data from both SDK generations | Fixed earlier | `protocolErrors.ts`; `conformanceAdapters.test.ts` |
| Tool arguments: explicit `null` kept | Fixed earlier | `toolArguments.ts`; `conformanceAdapters.test.ts` |
| Tasks: first-round input, opaque state, fresh IDs, no repeated effects | Fixed earlier | `tasksExtensionSession.test.ts`, `modernTasksDispatch.test.ts` |
| Tasks: schema parameter headers and output validation | Fixed earlier | `conformanceAdapters.test.ts` |
| Tasks: restart, owner revocation | Fixed earlier (#1156) | built-app receipt above |
| Catalogs: every page of resources, templates, prompts and tools; repeated cursor stops | Fixed earlier | `catalogPagination.ts`, `toolDiscovery.ts`; `conformanceAdapters.test.ts`, `toolDiscoveryPagination.test.ts` |
| Modern subscriptions | Fixed earlier (#1158) | `modernSubscriptions.test.ts` |
| Cancellation and progress through routes and the proxy; no default deadline | Fixed earlier | `proxyForward.test.ts`; `tools.ts` progress-aware timeout |
| Modern HTTP separate from Tasks; Skills Final in both clients; Apps docs and browser checks | Fixed earlier (#1119, #1153, #1155, #1160, #1161) | sections above |
| One shared `@modelcontextprotocol/core` | **Fixed now** | `sdkPackageAlignment.test.ts` |
| Modern-only stdio | Deliberately not supported until FLUJO owns that process lifecycle | boundary table above |
| Installed Windows/Linux and combined release checks | **Covered on November 27**: the packaged checks of every host release workflow now run a local program server and an OAuth server against the installed app | `scripts/packaged-acceptance/mcp-checks.mjs`; `packaged-acceptance.test.mjs` |

### Deliberate choices

- FLUJO sends the `resource` parameter only when the server publishes protected
  resource metadata, like both official SDKs. Servers without it predate the
  current rules, and an unexpected `resource` can break their sign-in.
- The S256 check refuses only new sign-ins. A server that never listed S256 keeps
  refreshing grants that already exist. All providers checked on November 25
  (Slack, Asana, GitHub, Linear, Notion, Atlassian, Sentry, Stripe) list S256.
- The official conformance tool now runs against FLUJO's client; see the
  November 27 section. (The November 25 note that it needed a command-line client
  no longer applies: a small bridge hands each scenario to a Jest test.)

### What is left

Nothing. The two open lines of November 25 are closed below.

## November 27, 2026: sign-in checked end to end without a person

The two items left on November 25 needed "a real third-party account" and "a
release pre-flight". Both are now automatic checks that run in CI.

### A real authorization server instead of a third-party account

`scripts/mcp-oauth-reference-server.mjs` starts a local OAuth 2.1 authorization
server and an MCP server protected by it. It is built from the official MCP SDK's
own server-side sign-in handlers (authorize, token, register, revoke and the
bearer check, MIT), not a mock: they check S256 PKCE, exact redirect addresses
and client authentication themselves. On top it adds rotating refresh tokens (a
reused refresh token ends the grant, as OAuth 2.1 asks), revocation, client ID
metadata documents read from the same `githubpages/oauth/client-metadata.json`
FLUJO publishes, the issuer in the redirect, and a step-up scope.

`__tests__/mcp/oauthReferenceServer.test.ts` drives FLUJO's real routes
(`/api/oauth/initiate`, `/callback`, `/reset`), its OAuth provider, its encrypted
storage and both client generations through four stories (v1 and v2, client ID
metadata document and dynamic registration). A headless request follows the
consent redirect back into the callback route, so nobody clicks Allow. Each story
checks, against the server's own log: the 401 challenge, the scope from the
challenge, S256, the resource indicator, registration fields, that only
ciphertext is stored, a tool call, refresh after expiry with a rotated token, use
after a restart, a token endpoint that is down for a moment, a step-up, a grant
the provider revoked, and revocation on reset. 32 tests; 22 failed before the
fixes below.

### Fixed by these checks

| Finding | Fix | Test |
| --- | --- | --- |
| One "service unavailable" from the token endpoint made FLUJO open a new consent page, although the grant was fine | Discovery and token requests that get 429/502/503/504 are repeated twice with a short wait (Retry-After honoured up to 5 s); MCP requests never are. If the refresh still fails, no new sign-in starts: the connection fails like any other and is retried, with the grant kept | reference test "keeps the sign-in when the token endpoint is down" |
| A tool needing one more scope prepared the right sign-in, but Authenticate refreshed the old grant and dropped it | Authenticate first resumes a sign-in FLUJO already prepared for this server (same server, endpoint, callback, valid state and code verifier) | reference test "asks for one more scope" |
| The v1 client could not step up at all: a refresh never adds a scope, and the SDK refreshed first | After a 403 `insufficient_scope`, the provider hands the v1 SDK the grant without its refresh token, so it starts the authorization the challenge asked for | same test, v1 stories |
| Background connections used a callback address the client never registered, so a new sign-in after dynamic registration was refused | A connection's provider uses the callback the stored registration lists | same test, dynamic registration stories |
| A server that refused a scope FLUJO already held got a new consent page every time (4 in the official retry-limit check) | No new sign-in when the refused scope is already granted; FLUJO reports the refusal instead | conformance `auth/scope-retry-limit` |
| Reset forgot the tokens but left the refresh token alive at the provider | Reset first revokes the grant at the provider's revocation endpoint (RFC 7009); best effort, bounded to 5 s, never blocks the reset | reference test "revokes the grant" |

### The official conformance suite

`@modelcontextprotocol/conformance` 0.2.0-alpha.12 (official, MIT) is a pinned dev
dependency. `__tests__/mcp/mcpClientConformance.test.ts` runs every client
scenario of its frozen 2026-07-28 requirement set: the tool starts its own
servers and launches `__tests__/mcp/fixtures/conformanceClientBridge.mjs` as "the
client"; the bridge hands the scenario to the test, where FLUJO connects with its
own factories, signs in through its routes with a headless browser and uses what
the server offers. The tool's own checks decide; a warning counts as a failure.

- All 25 sign-in scenarios, for the v2 client at 2026-07-28 and at 2025-11-25 and
  for the v1 client at 2025-11-25 (the newer scenarios forced onto the older
  protocol, because the same sign-in rules apply there): 75 runs.
- The 7 request scenarios (standard and custom headers, invalid tool headers,
  request state, `_meta`, tool calls, no network `$ref`), v2 client at 2026-07-28.
- `npm run conformance:mcp` (server mode) now uses the same pinned package.

### Installed checks before release

`scripts/packaged-acceptance.mjs` already runs on the installed npm package
(`verify-full.yml` on Ubuntu and Windows, `publish-npm.yml`) and on the installed
Windows checkout (`installer.yml`). Its host forms now end with three MCP checks
(`scripts/packaged-acceptance/mcp-checks.mjs`): a dependency-free local program
server answers a tool call; a server behind the reference authorization server
signs in through the real routes and redirect and refreshes an expired token;
after a restart the sign-in works and refreshes with no new consent, and reset
revokes the grant. The container form starts local program servers only after
the owner approves them, so it runs no MCP checks; the client code it would run
is the same as on the host forms.

Verified locally: both Jest suites (32 and 82 tests), the existing sign-in suites,
`packaged-acceptance.test.mjs` and the workflow contract. The packaged MCP checks
need a production build and run in CI with the release workflows.
