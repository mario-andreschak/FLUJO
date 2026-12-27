# Which websites may use FLUJO

The AI and agent addresses are `/v1/models`, `/v1/chat/completions`, `/v1/responses`,
`/v1/messages`, `/v1/messages/count_tokens`, `/v1/a2a`, `/v1/a2a/card` and
`/.well-known/agent-card.json`. Any program may ask them. For a request of a browser FLUJO
decides by the website that sends it:

| Who asks | Answer |
| --- | --- |
| A program (no `Origin`, no `Sec-Fetch-Site`) | As before: network, sign-in and workspace settings decide |
| FLUJO's own page, also over the home network, https or in the desktop app | Let in |
| A page on this computer: `http://localhost:<port>`, `http://127.0.0.1:<port>`, `http://[::1]:<port>` | Let in |
| Any other website that sends a valid key, where this FLUJO uses keys | Let in |
| Any other website the person allowed in **Settings → Privacy and access → Websites that may use FLUJO** | Let in |
| A program whose page has no website (`Origin: file://`), once the person allowed it there | Let in |
| Every other website, with any method and any kind of content | 403 |
| A browser that reached FLUJO under a host name it does not know | 403 |

Where FLUJO uses keys (`FLUJO_OWNER_AUTH_FILE`, sign-in for several people), only the key
counts for another website: neither the list nor the sign-in cookie of the person lets it in.
What was allowed before counts again when nobody needs a key any more.

`GET /v1/chat/completions` gives an agent work with the address alone. An older browser, and any
browser over plain http in the home network, does not say that a website is behind it, and no
browser tells a typed address from a link in a mail. So FLUJO takes such a request of a browser only
from its own page or a website that may use it. Programs can use it as before, and everybody can use `POST`.
`/api/browse`, `/api/data-folder` and `/api/projects` follow the same rule when their address names a
folder, because it may lie on another computer, which would learn who asks.
A worker takes its token from any website.

`Access-Control-Allow-Origin` always names the one website that was let in. All other
addresses (`/api`, `/mcp-proxy`, `/mcp-flows`, the rest of `/v1`) answer no other website at
all, allowed or not, except the few in `PUBLIC_API_EXACT_PATHS` that a sign-in page or a
webhook has to reach. Those have a check of their own.

The address of the app views (port 4201) answers the app's own pages and the pages that may
show it: FLUJO and `FLUJO_MCP_APP_HOST_ORIGINS`. The browser app's live view has a secret in
each of its addresses, which takes the place of this check.

## Where it is in the code

- `src/proxy.ts` asks for every address. `otherWebsiteOf` in `src/utils/http/localRequest.ts`
  says which website sent a request.
- `src/backend/services/websites/` keeps the list. The allowed websites are saved for the
  whole FLUJO; the ones turned away are kept in memory, each once and only the last ones.
  A damaged list lets no website in, and allowing one writes it anew.
- `door.ts` in the same folder is the only place that sets `Access-Control-Allow-Origin`; the
  lint rule `flujo/websites-through-door` keeps it so.
- `GET`, `POST` and `DELETE /api/websites` belong to the page in Settings; with several people
  only an admin may use them.
- `/api/storage` serves only what the page itself keeps there. Everything else has a route of
  its own.
