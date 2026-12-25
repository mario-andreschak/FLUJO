# Magic links & navigation (#374)

FLUJO's app-shell state (which flow/conversation/server is open) is reflected
in the URL as query params on the existing pages — there are no new route
segments. Every "copy link" affordance and every deep-link consumer shares
one builder, `src/frontend/utils/magicLink.ts`, so the scheme below is
authoritative.

## URL scheme

| Entity | Magic link | Behaviour on open |
|---|---|---|
| Flow (view in dashboard) | `/flows?flow=<id>` | select the flow |
| Flow (open editor) | `/flows?flow=<id>&mode=edit` | open the FlowBuilder directly |
| Conversation | `/chat?conversation=<id>` | select that conversation |
| Message | `/chat?conversation=<id>&message=<msgId>` | select conversation, scroll to + highlight message |
| New chat bound to a flow | `/chat?flow=<id>` | create a new conversation for that flow (one-shot) |
| Model | `/models?edit=<id>` | open that AI beside the list |
| App (MCP server) | `/mcp?server=<id>` | open that app beside the list |
| Tool of an app | `/mcp?server=<id>&tool=<name>&args=<json>` | open that app with the tool filled in (long arguments: `…&tool=<name>#args=<json>`, which stays in the browser); it runs only when the person presses "Try" |
| Add an app | `/mcp?add=menu`, `?add=ai`, `?add=myself` | open the sheet that adds one |

Rules:

- Unknown/invalid ids are **ignored silently** after a `log.warn` — never
  thrown, never leaked. Ids only; magic links must never carry secrets,
  tokens, or key material.
- Params that represent *durable* state (`flow`, `mode`, `conversation`,
  `server`) stay in the URL so Back/Forward and refresh keep working.
- Params that represent a *one-shot action* (`?flow=<id>` on `/chat`)
  are consumed and cleared with `router.replace()` once handled.

## Building blocks

- `src/frontend/utils/magicLink.ts` — pure `magicLinkPath()` / `magicLinkUrl()`
  builders. Always `encodeURIComponent`s ids via `URLSearchParams`.
- `src/frontend/hooks/useSearchOf.ts` — what a page reads of its address and
  writes into it, with the click.
- `src/frontend/components/shared/CopyLinkButton.tsx` — a small "copy a
  shareable link to this entity" `IconButton`, with a `document.execCommand`
  fallback for non-secure origins where the Clipboard API is unavailable (also
  exports the underlying `copyText()` helper for menus with a "Copy link"
  entry). Present on agents, apps and AI models. A chat and a message have
  "Copy link" in their own menus; their addresses are made and read by
  `src/frontend/utils/chatAddresses.ts`.

## Back means Back

The pages Agents, AI models, Apps and Automations keep no state of their own for
what is open: it is read from the address on every render (`useAgentsAddress.ts`,
`useModelAddress.ts`, `useAppAddress.ts`, `useAutomationAddress.ts`). The first thing that opens adds
one history entry; going from one entry to the next replaces it, so Back always
leads to the plain list. The day and the followed start on the map of Automations
stand in the address too. An automation opened from the day or the map adds an
entry of its own, so Back leads to that day or map. Entries that a click on the
page made carry a mark in `history.state`: closing goes back only from such an
entry, and otherwise replaces the address. Deleting always replaces it.

## Known follow-ups (out of scope for this pass)

