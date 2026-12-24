# Provider catalogue URL boundary

The provider name is now inferred from the parsed HTTP/HTTPS hostname rather
than substring matches against the entire URL. This targets CodeQL alerts
[14](https://github.com/mario-andreschak/FLUJO/security/code-scanning/14),
[15](https://github.com/mario-andreschak/FLUJO/security/code-scanning/15),
[16](https://github.com/mario-andreschak/FLUJO/security/code-scanning/16), and
[154](https://github.com/mario-andreschak/FLUJO/security/code-scanning/154).
Provider text in another host, user info, path or query no longer selects that
provider's header format or OpenAI chat-model filter. Azure resource domains,
Requesty/OpenRouter whole-domain suffixes, case/trailing-dot normalization and
configured local/LiteLLM endpoints remain supported.

This is provider recognition, not an outbound endpoint allowlist. Explicitly
configured local/custom endpoints still receive their normal catalogue request.
Catalogue requests refuse redirects to prevent forwarding provider credentials
to another endpoint. An operator using a redirected catalogue URL must enter
the final base URL. Failure diagnostics omit URLs, raw upstream errors,
responses, headers and unrecognized response bodies; thrown errors use a fixed
message. This does not claim to redact every model-service or frontend logger.

At base `d6ffb0b29ec7abaf3c8e57d85aa35bb36e29019b`, 61 focused tests across four
suites passed on Windows with locked Next 16.3.8 dependencies. Tests cover
host/userinfo/path/query confusion, correct provider selection, preserved local
and proxy support, header and filter behavior, redirect refusal options and
credential/error/body omission from diagnostics. Existing provider catalogue
normalization tests passed. Changed-file ESLint and diff checks passed. Network
requests were mocked; no live account/provider call or installed-release result
is claimed. Full type/build and a fresh integrated scan remain required. No
scanner policy change or alert dismissal is included.

## Where a stored key may go

The follow-up for findings 215/216, whether a stored key can reach an address
or provider that is not saved yet, is closed. A stored key belongs to the origin
(scheme, host and port) and the provider it was saved for. One function decides
this for every request that pairs a stored key with an address:
`keyForDestination` in `src/backend/services/model/storedKey.ts`, with the
comparison in `src/shared/types/model/keyDestination.ts`, which the form uses too.

- **What counts as stored:** a key encrypted in an AI model, the key of the
  model a duplicate is made from, and a workspace variable
  (`${global:NAME}`) that saved AI models use. A key the person types goes where
  they say. A variable goes to a new place once the person chooses it there in
  the form (`keyChosenHere`), or while no saved AI model uses it.
- **What counts as the same place:** the same origin with any path. Upper and
  lower case, a default port and one trailing dot make no difference. Another
  port, `http` instead of `https`, a subdomain, or another provider at the same
  address is another place. Local addresses follow the same rule.
- **What happens otherwise:** everything else is saved, the key is left empty,
  and the form asks for it. The model list is read without a key. The connection
  test sends nothing and says which key is missing. Ollama takes any key, so
  nobody is asked for one. This also covers a restored older version, a model
  copied from another machine or into a team workspace, and a model from an
  installed package; each of these says that a key is needed.
- **Redirects:** the model list follows none. OpenAI-compatible, Azure, media,
  embedding and connection-test requests leave the key behind when a server
  sends them to another origin. The Anthropic SDK did not, so those requests
  follow redirects only at the same origin and otherwise name the address to
  enter.

Chats, streams, embeddings, voice recordings, pictures and videos take a model
id and never an address of their own. They use the key and the address from the
same saved record, so they are covered when that record is saved.

Tests:

- `__tests__/model/keyDestination.test.ts`: the comparison and the decision
- `__tests__/model/modelRestApi.test.ts`, "a stored key stays with the address
  and provider it was saved for": create, update and the connection test
- `__tests__/model/providerModelService.test.ts`: the model list
- `__tests__/model/keyStaysAtItsOrigin.test.ts`: redirects, with real servers
- `__tests__/frontend/components/ModelModalKeyStaysHome.test.tsx`: the form
- `__tests__/fleet/fleetReceive.test.ts` and
  `__tests__/packages/installPackage.test.ts`: a copied or installed model says
  that it needs a key
- `__tests__/sharedItems/keyStaysHome.test.ts`: a copy into a team workspace, a
  restored version and a copy from another machine, with the real model service
- `__tests__/frontend/components/ChangeHistoryDialog.test.tsx`: the notice after
  a restore
- `docs/feature-map/steps/ai-setup-key-stays-home.json`: the running app

Not covered: the command-line tools (Codex, Claude Code, Antigravity) and
Google's SDK make their own requests, to addresses their vendors choose or, for
Codex, to the saved address. Secret headers of connected apps have their own
rule in `src/utils/mcp/headerDestination.ts`.
