# Programs that run here and answer over HTTP

*Issue [#392](https://github.com/mario-andreschak/FLUJO/issues/392).*

Most local MCP servers talk to FLUJO over their input and output. Some packages in the MCP Registry start on this
computer in the same way (`npx …`, `uvx …`, `docker run …`) but answer over HTTP. FLUJO installs, starts and stops
them like every other local app. The person does not start anything by hand and does not pick a port.

## What a person sees

- In the install choices, such a package is named by how it runs, with "over HTTP" next to it. It comes after the kinds
  that need no port.
- Starting takes as long as the program needs to answer. A Docker image that is still downloading is not an error; what
  the program prints shows in the app's log.
- Restart, turning the app off, deleting it and closing FLUJO all stop the program, everything it started, and its
  Docker container.
- A key the package asks for is asked for during the install. FLUJO tries the app without it too, because many publishers
  call a value required that is not. When that start fails, the app says "Needs a key" and why, and starts again when the
  key is entered.

An app saved by an older FLUJO that said "start it yourself" offers "Let FLUJO start it" on its settings page.

## How it is saved

Such an app is a `stdio` config with one more field:

```json
{
  "transport": "stdio",
  "command": "npx",
  "args": ["-y", "@example/weather", "--port", "${port}"],
  "env": { "WEATHER_KEY": "…" },
  "http": { "url": "http://127.0.0.1:${port}/mcp", "type": "streamable" }
}
```

- `${port}` in the address, the arguments and the environment is the free port chosen for this start.
- `type` is `streamable` or `sse`. `headers` may name values from the environment as `${env:NAME}`; a header whose value
  is empty is not sent.
- `requiredValues` lists the keys and settings the publisher calls required. A successful test without one, or removing its
  row, takes it off the list.

It stays a `stdio` config because the program is one FLUJO starts. Everything that guards those (consent for programs on
this computer, isolation, private homes, stopping on exit) applies without a second copy of the rules.

## How it runs

FLUJO starts `bin/http-tool-server.mjs` in place of the program. This small bridge

1. picks a free port and starts the program with it,
2. asks the address until the program answers, for as long as the program runs,
3. passes the messages between FLUJO and the program on,
4. ends the program, its children and its container when FLUJO closes the connection, also after a crash of FLUJO.

The bridge waits for an answer as long as the program runs, also for hours. The older HTTP kind (`sse`) keeps its session
in one stream; when that breaks, the bridge ends and FLUJO starts the app again.

If the address is fixed and something else already uses it, the bridge says so and waits until it is free.

## Addresses

The registry writes the address as a template, for example `http://localhost:{PORT}/mcp` or
`http://{--host}:{--port}/mcp`. `httpProgramOf()` in `src/utils/mcp/registry.ts` binds these names to the package's
own arguments and environment, and turns the port into `${port}`.

Only addresses on this computer are accepted, by the installer and again by the bridge. Some publishers put a public
address into this field. FLUJO offers those as an online app, with the checks for online apps, and starts no program
for them.

## Other places

- Workspace copies and team copies carry `http` and `requiredValues`.
- The Claude export points Claude at FLUJO's own address for the app, because Claude cannot start this kind.
- An app with an address on this computer that someone else starts cannot be put into a package: nobody would start it
  for the person who installs the package.
