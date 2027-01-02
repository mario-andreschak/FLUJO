# MCP Skills

FLUJO's `io.modelcontextprotocol/skills` adapter is reconciled with
[Final SEP-2640](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/b0a66b133ddfaf193a70b526a31bc2aa7172f28a/seps/2640-skills-extension.md).
The retained methods, entries, digests, 512-file/16MiB limits, nested skill consent,
and direct `skills/get` retrieval agree with the Final contract. FLUJO
advertises the extension on every MCP connection (both older and newer protocol versions) unless Skills are turned off for that app.
An empty/partial listing does not prevent direct URI retrieval. See the
[scoreboard evidence](../engineering/acceptance/mcp-scoreboard/skills.md) for the client flow. Browser and installed
qualification remain separate from source/fixture results; see
[MCP conformance qualification](../engineering/acceptance/mcp-conformance-1093-2026-10-12.md).

## Enabling Skills

Skills are on for every MCP server unless the user turns **Offer skills** off under
**What it may do** on the app's page (#1448). A server under an isolation or host-trust policy keeps
the switch as the person approved it, so there Skills stay off until switched
on (`mcpSkillsEnabled` in `src/shared/utils/mcpClientFeatures.ts`). FLUJO
inspects the server-side extension capability and calls `skills/list` or
`skills/get` only when the switch is on and the server advertises the
extension. FLUJO also advertises the client-side
`io.modelcontextprotocol/skills` extension during initialization or on modern request metadata. Servers that
require mutual extension negotiation can then accept its Skills requests.

## Agents discover and load skills

Every step whose bound MCP servers offer skills gets one tool,
`load_mcp_skill` (`src/backend/execution/flow/handlers/mcpSkillTools.ts`). Its
description lists each skill as `server:name`, its `skill://` URI and its
description, straight from `skills/list` (following cursors). The list
takes at most a fiftieth of the AI's context window: long descriptions are
shortened to fit, and skills whose names do not fit are counted and reached with
`find`. No skill text is read until the agent calls the tool. Then FLUJO asks
the person once per conversation and manifest digest ("Allow" / "Do not
allow"), records the same approval as **Give it to the open chat**, reads every file of
the skill through the size and SHA-256 verifier, and returns the text as a
clearly marked untrusted-data tool result. A run nobody watches cannot approve a
new skill; one already allowed in that conversation still loads.

On **Apps**, open the app and unfold **What it can do, one by one** to see **Skills**. Discovery does not load or activate
anything. Pressing **Look** on a skill and then **Give it to the open chat** is a separate user action: the host
records a workspace- and conversation-scoped approval for the exact server,
normalized URI, and current manifest digest before verifying the content. The
loaded bytes remain in browser session memory. The message box of that chat then
offers those skills among its "/" commands (under "Skills"); a chosen one stands above the box and goes with one message.

## Validation and trust

A successful listing is still untrusted remote data. FLUJO validates:

- the hierarchical resource URI and top-level `SKILL.md` entry point;
- Agent Skills `name` and `description` constraints;
- complete resource declarations, uniqueness, and containment;
- lowercase `sha256:<64 hex>` digests and non-negative byte sizes;
- at most 512 resources and 16 MiB of declared content per Skill;
- the bytes, declared size, and SHA-256 digest of every resource it loads.

`resources/directory/read` is used only when the downstream extension
advertises `directoryRead: true`. Dynamic Skills have no stable digest and are
discoverable but cannot pass the verified loading boundary.

Identity is always server-qualified. A URI advertised by server A is distinct
from the same URI advertised by server B. The standalone `mcp-flujo` server
rewrites downstream identities to `skill+flujo://` URIs so this distinction is
preserved on its aggregated surface.

Verification is not approval. Reading a generic resource, including
`SKILL.md`, never approves or activates a Skill. Approvals expire with the host
session and are scoped to one workspace and conversation. A changed manifest
digest invalidates both approval and the UI's session-memory selection and
requires another explicit load. When a user selects a loaded Skill for a turn,
FLUJO reloads and verifies it server-side, then inserts a clearly marked
untrusted data message into that turn's model wire context. Any number of Skills
can be selected. Every `SKILL.md` is in the message whole; other files are too, up
to a quarter of the AI's context window, and the rest are kept as files of the chat
that the AI opens with `read_resource`. The message is never
copied into durable chat history or trusted Persona instructions.

## Proxy and standalone behavior

An exposed per-server proxy advertises Skills only when all existing proxy
gates pass, Skills are enabled for that server, and the downstream capability
is present. The proxy remains localhost-only, encryption-lock gated, and
stateless; it forwards discovery and optional directory reads but owns no
approval state.

The standalone `mcp-flujo` process implements the same Final revision. Its
localhost control route aggregates enabled downstream catalogs with bounded
pagination, validates the final catalog with the host schema, and rewrites
server-qualified URIs. The standalone client also validates list/get responses
against package-local copies of the same URI, digest, containment, duplicate,
and size rules. Reads of rewritten Skill resources pass through FLUJO's
size/digest verifier.

Malformed Skills request parameters return JSON-RPC `-32602` before downstream
execution, including invalid listing/directory cursors and missing or empty
Skill URIs. Invalid or unknown standalone Skill URIs reported by the control
route as HTTP 400/404 use the same code, as required by
[Final SEP-2640](https://github.com/modelcontextprotocol/modelcontextprotocol/blob/b0a66b133ddfaf193a70b526a31bc2aa7172f28a/seps/2640-skills-extension.md#retrieval-via-skillsget).
Authentication, locked storage, transport failures, malformed server results
and unexpected backend failures remain service failures. Validation details
identify fields without returning their supplied values.

## Explicit exclusions

Remote Skill content cannot:

- install packages, repositories, archives, or MCP servers;
- expand tool, filesystem, root, or network authority;
- activate itself or persist approval across conversations;
- enter trusted Persona instructions automatically;
- expose secrets or bypass the existing disabled-server, lock, workspace,
  proxy-exposure, or same-server boundaries.

When the SEP changes, update the revision constant, schemas, validators, proxy,
standalone adapter, documentation, and compatibility tests together.
