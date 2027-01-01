# Network access

Use **Settings → Privacy and access → Who can open FLUJO** to choose one deployment posture:

- **This computer only** (Localhost, the default) — FLUJO's main port and app-view port accept connections from this computer only.
- **Devices in this network** (Local Network) — listen on all interfaces and accept private LAN addresses
  and this machine's hostnames. People sign in with their own names and passwords.
- **The internet** (Public) — accept any hostname. This setting controls exposure, not owner
  authentication or user isolation; use it only behind authenticating HTTPS
  controls. Public/shared release acceptance remains open.

The one setting controls the UI, API, OpenAI/MCP endpoints, Host/Origin guard,
and MCP Apps sandbox binding together. Restart FLUJO after changing it.

The two wider choices need a sign-in, and Settings asks for it in the same place.
When FLUJO starts without a sign-in (none was set up, or the owner file has no
valid credential), it opens on its own computer only, whatever was chosen, and
says so on every page. When people sign in and only the list of people is
missing, FLUJO stays reachable, but nobody gets in
[until the list is back](../guides/multi-user.md#keep-the-list-of-people). In a container FLUJO cannot tell its own
computer from others: there it answers nobody until somebody can sign in, and the
page names the command: `docker compose exec flujo node scripts/accounts-cli.mjs init <name>`.

Turn on sign-in under **Settings → People → People and signing in**. [Several people on one
FLUJO](../guides/multi-user.md) explains it, also for somebody who uses FLUJO alone.
Whoever runs FLUJO for one owner on a server can use an owner file instead: programs
send [a key of their own](../security/owner-access-v1.md), and the owner
[signs in with one in the browser](../security/owner-browser-session-v1.md).

## Use FLUJO from a web page

Programs, and pages that run on this computer (`http://localhost:<port>`), can use
`http://localhost:4200/v1` without any setting. A page of another website is turned away until
you allow it:

1. Open the page and let it ask FLUJO once. It gets the answer 403.
2. In FLUJO open **Settings → Privacy and access → Websites that may use FLUJO**. The website
   stands under **Turned away** with its address and the time.
3. Press **Allow** and try again on the page. **Take back** ends it at any time.

An allowed website can give your agents and AIs work, with all their tools, and read the
answers. Where people sign in or FLUJO uses keys, the website sends a key instead
(`Authorization: Bearer <key>`), and there is no list. Your browser may ask you as well whether
the page may reach devices in your network. The full rules are in
[Which websites may use FLUJO](../security/websites.md).

## App views

App views require no additional configuration on localhost or a plain-HTTP Local
Network install. FLUJO discovers the browser-visible host automatically and uses
port `4201` for the sandbox, or the next free one while another program has it
(**Settings → Privacy and access** names it). Behind HTTPS it tries the same host name on port
`4201` over HTTPS. When that does not answer, the app view says so and leads to
**Settings → Privacy and access → Address for app views**; an address entered there
works at once. Whoever starts FLUJO can set it as
`FLUJO_MCP_APP_SANDBOX_PUBLIC_URL` instead, which wins over the field. Use
`{app}` as one complete hostname label,
for example `https://{app}.sandbox.example.com/sandbox.html`, and proxy those
wildcard hostnames to FLUJO's plain HTTP port `4201`. Without wildcard
DNS/TLS, set the same variable to a single shared sandbox origin instead
(for example `https://sandbox.example.com`); the App key then travels in the
authenticated sandbox URL. Preserve the browser's
`Host` and `Referer` headers through the proxy. Docker Compose publishes both
listener ports to host loopback by default; change those mappings when other LAN
devices or a reverse proxy need to reach them.

**Localhost behind your own signed-in front door.** Some setups keep FLUJO in
Localhost mode on a server and put their own sign-in gateway on the same
machine in front of it. App views then need the gateway's addresses, and FLUJO
a key by which it knows that the gateway has checked somebody. Set these four
together where FLUJO is started (environment or `.env` file):

```
FLUJO_EXPOSURE_MODE=localhost
FLUJO_OWNER_GATE_TOKEN=<at least 32 random characters>
FLUJO_MCP_APP_SANDBOX_PUBLIC_URL=https://sandbox.example.com/sandbox.html
FLUJO_MCP_APP_HOST_ORIGINS=https://flujo.example.com
```

What the gateway does with each request:

- It forwards dashboard requests to FLUJO with FLUJO's own address as `Host`
  and, when the browser sent one, as `Origin` (for example
  `http://127.0.0.1:4200`). Localhost mode refuses changes from any other
  origin.
- It sends `X-Forwarded-Host` and `X-Forwarded-Proto` (the address the browser
  used), and the key as `X-Flujo-Owner-Gate`, in place of any such header the
  browser sent. Whoever is signed in at the gateway then counts as the person at
  FLUJO's computer: agents with memory, meetings and machines work, too.
- Without the key it sends the two forwarding headers only with the request to
  `/api/mcp/app-sandbox`, because FLUJO's local-only controls refuse other
  requests that came through a proxy.
- It forwards the sandbox address to port `4201` with the browser's `Referer`.
- It keeps its own sign-in cookie to itself, and marks it `HttpOnly`: when the
  sandbox uses another port of the dashboard's host name, the browser sends
  that host's cookies to the sandbox too.

FLUJO then hands out the sandbox address only to requests that come through
the gateway. A browser on the machine itself keeps using
`<app>.localhost:4201`, and the listed origins are added to, not swapped for,
the local ones. With Localhost chosen only on the Settings page, the address
still works, because it can be entered there under **Address for app views**;
`FLUJO_MCP_APP_HOST_ORIGINS` is ignored, so origins left over from an older
hosted setup stay switched off.
At startup FLUJO writes one line starting with `[FLUJO] MCP Apps sandbox` to
its output, saying which values it uses or ignores and why; a wrong value is
ignored and app views keep the local address.

`npm run journey:front-door` checks this whole setup after `npm run build`: it
starts a throwaway FLUJO this way behind a local HTTPS gateway with a sign-in
(`scripts/front-door/proxy.mjs`), signs in with a browser, and checks that an
app view shows in a chat. CI runs it in the `First-use journey` job.

See [MCP Apps host support](../../docs/features/mcp/apps.md) for protocol behavior,
security guarantees, display modes, compatibility limits, and the versioned
compliance matrix.

[Back to installation](install.md) · [Start here](README.md)
