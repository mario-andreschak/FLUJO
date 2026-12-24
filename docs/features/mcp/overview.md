# Apps and MCP

An MCP server exposes tools, resources, prompts, or interactive Apps to FLUJO. A model can use only the capabilities that its agent and connection configuration make available. Connecting a server does not automatically make every tool appropriate for every agent.

1. Open **Apps → Add an app**.
2. Say what you need, or paste an address, a GitHub link, a command or a config. FLUJO sees what it is. Below the field are
   the ready-made apps and, while you type, what the open market has.
3. Look at where it runs, and enter the keys it asks for. You can also enter them later.
4. Open the app and press **Try** beside a tool that only reads.
5. Add the tools your agent needs in **Agents**.

An app that is saved has not proven anything yet. **Works** in the list says that it started; only a tool you tried
says that it does what you need. In Agents, choose **Start simple**, bind the tested AI and the tool, save, and use
**Try my agent**. Tool approvals, the Expert graph, the debugger and the way for outside programs stay available.

What an app may do, the values its tools always get, the way for outside programs and the technical details stand
folded at the end of its details. Everything there saves itself; only what starts or reaches the app has
**Save and restart**, because these fields depend on each other.

Local servers run as processes with the host user's permissions. Installing a repository can execute its installation/build scripts. A remote server receives requests at its configured URL. Tool approvals help review actions but do not turn arbitrary local processes into a sandbox.

Use [local server setup](local-servers.md), [GitHub server setup](github-servers.md), or [launch-and-connect](launch-and-connect.md) for the relevant transport. See [MCP Apps](apps.md) for the separate sandbox origin used by interactive interfaces.

For remote OAuth sign-in, FLUJO prefers [CIMD client metadata](oauth-cimd.md),
with DCR retained for compatibility. The default document is hosted on GitHub Pages
at `flujo.com.co`; custom addresses can publish their own document.
