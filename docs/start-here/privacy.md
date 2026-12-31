# Your data, providers and costs

FLUJO is MIT-licensed software that runs on your computer. It does not include a model-provider plan or free access to connected services.

## What leaves your computer

Your workspace stores agents, model connections, conversations and settings locally. When you choose a cloud model, its provider receives the prompt, selected context and authentication needed for the request. Connected tools may send data to their own services. Using local Ollama can keep model inference on your computer; check the tools you enable too. Ollama also offers models of its own cloud, such as `gemma4:cloud`. They answer on the internet, and FLUJO shows them apart, with the place your messages go to.

A text in a chat or a ticket loads nothing by itself. Where an answer names a picture of another website, you see **Show picture** with the name of that website. An AI that read something harmful could write words of your chat into the address of a picture, and loading it would send them there.

Cloud API calls, connection tests and scheduled runs may incur provider charges. Subscription connections use the account's model access and allowance. Local models need your own hardware. A fallback policy can send a request to another configured provider when the selected failure conditions occur; each provider's terms and charges apply.

## Protect stored credentials

Give your workspace a password in **Settings**. The public default password provides obfuscation, not a private vault. Older plaintext records require explicit repair; follow the [encryption and migration guide](../../src/utils/encryption/README.md).

Store keys in connection fields or **Settings → Running and limits → Values apps share**, then bind them where needed. Do not put secrets in prompts, screenshots or issue reports.

Backups and portable-worker snapshots can contain credentials. Keep them private and use the [workspace transfer guide](../features/hot-clone-workspace.md) before moving them to another machine.

## Connected tools have permissions

Installing a GitHub server can run its installation and build scripts. Local tools execute with the FLUJO server's operating-system permissions. A remote connection sends requests to the configured service. Review the source and the tools you grant; optional tool approvals let you review actions but do not sandbox local programs.

Interactive MCP Apps have a separate browser sandbox. That browser boundary does not turn their server-side tools into isolated host processes. [Apps support and limits](../features/mcp/apps.md).

## Browser and screen

**Apps → … (More for this list) → Browser and screen** decides what agents may do on the machine that runs FLUJO:

- **Use a browser**: agents open web pages in their own window. Every agent may; choose **Ask me first** to be asked in the chat instead.
- **See the screen**: the AI gets a picture of everything on the screen, other windows too, and the picture goes to the provider of the AI. FLUJO asks first. This works only for a person at this computer: it is off when other computers can reach FLUJO.

In the chat you answer **Allow for this agent**, **Always allow** or **Not now**. Whoever starts FLUJO can fix the choice for the browser with `FLUJO_BROWSER_ENABLED`; the page then says so.

## Anonymous usage sharing

FLUJO sends one anonymous daily-active pulse by default. Its payload contains the app version, platform, install method, UTC date and an identifier that changes each day. It does not include flows, prompts, models, keys, filenames, account details or a permanent installation identifier.

The start page says so once, before the first one is sent, and offers to turn it off. Later the switch is in **Settings → Privacy and access → Be counted once a day**. Operators can point `FLUJO_TELEMETRY_URL` at a compatible self-hosted collector.

## Looking for newer versions

Once a day FLUJO asks the npm registry which version of `flujo-ai` is the newest and GitHub for the notes of its releases. It sends nothing about you or your installation. The first notice of a newer version says so and offers to turn it off; the switch is in **Settings → General → Updates → Say when there is a new version**. [Newer versions of FLUJO](new-versions.md).

## Keep the default local boundary

The default local profile has no owner login. Workspaces organize one operator's data; they do not provide separate user accounts or access control. Public/shared hosting is not an accepted deployment profile. Read [network access](network.md) and the [security policy](../../SECURITY.md) before exposing an installation.

[Install](install.md) · [Capabilities](capabilities.md) · [Start here](README.md)
