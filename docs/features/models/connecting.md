# Connect a model

Open **AI models → Add an AI**. What FLUJO found on this computer comes first (**Use** adds it in one click), then the well-known services with a sign-in or a key, then AIs that run on this computer. **Another provider or address** takes any other service: choose it, enter its address and key, and pick the model it offers or type its exact name.

- **ChatGPT:** choose **ChatGPT**, then **Sign in with ChatGPT**. OpenAI's page opens in your browser, and FLUJO goes on by itself once you are signed in. The Codex program FLUJO brings does the sign-in and keeps it, where `codex login` keeps it too; FLUJO does not see your password. When FLUJO runs in a container, on a server or on another computer than your browser, it shows a code to enter on OpenAI's page instead. A terminal still works: **Another way** shows the command.
- **Claude:** FLUJO works with Claude Code on the computer it runs on. Run `claude auth login` there; FLUJO notices when you are signed in. A sign-in that is there already is used with one click. When FLUJO runs in a container or on another computer, `claude setup-token` makes a token to paste.
- **A key from the Claude Console or OpenAI:** choose **Claude** or **OpenAI** under **With a key** and paste the key. FLUJO asks the service first: a wrong key is said at once and nothing is saved. With a right one you get the service's AI for everyday work, and its strongest and its quick one beside it.
- **Cloud API:** use a credential issued by that provider with access to the selected model. An OpenAI-compatible endpoint is not necessarily identical to OpenAI; choose the appropriate adapter and base URL.
- **Google Antigravity:** install Antigravity and sign in on the machine running FLUJO. Credentials in a browser on another machine do not automatically authenticate the server.
- **Ollama:** start Ollama, download a model, and use its reachable address. In Docker, FLUJO looks for it [on the computer Docker runs on](../../start-here/docker.md#an-ai-that-runs-on-this-computer).

Saving creates a configuration. Use **Test it** (in the **⋯** menu of the open AI, or under **Sign-in and technical details**) to check actual access before using it in an agent. Tests can consume model quota. For failures, inspect authentication, model availability, endpoint, rate limits, and the runtime's PATH. Open **Sign-in and technical details** to replace the key; masked credential placeholders should not be copied to other connections.

A saved key stays with the address and provider it was saved for. When you change either one, FLUJO asks for the key again, also when the key comes from a workspace variable. You can save the other changes first and enter the key later. Another path at the same address, a new name or other settings keep the key.

OpenRouter offers three provider profiles: **OpenRouter** uses Responses through the OpenAI SDK, **OpenRouter Messages** uses the Anthropic Messages SDK for compatible Claude models, and **OpenRouter Agent SDK** uses `@openrouter/agent` and `callModel`. Responses and Agent SDK use `https://openrouter.ai/api/v1`; Messages uses `https://openrouter.ai/api` because the Anthropic SDK appends `/v1/messages`. All profiles use your OpenRouter API key. Select the technical model ID from OpenRouter's catalogue and set **Reasoning effort** where supported by that model.

The Agent SDK integration supports streaming text and tool arguments, cancellation, usage reporting, and request inspection. It uses the SDK's manual-tool mode so FLUJO executes MCP tools and handoffs with its existing approval and execution controls. Each SDK call makes one provider turn; FLUJO supplies the updated history for the next turn.

An AI model of another of your machines comes from **Use here…** on the page Machines, not from this form. It shows as "<model> · <machine>" and its provider as **My machines**: it runs on that machine with that machine's tools, and the conversation with its tool steps stays there ("Open on <machine>" under an answer). Its address and key belong to the page Machines and cannot be edited here. See [Machines](../fleet.md).

Cloud requests send content and credentials to the selected provider. Store secrets in the credential fields, not agent prompts. Set a private encryption password in Settings if you need protection against access to stored data.

Continue with [your first conversation](../../getting-started/README.md) or [model settings](settings.md).

## LiteLLM

For a new connection, **LiteLLM** uses Responses. If your proxy only supports Chat Completions, choose **LiteLLM Chat Completions**. Existing saved connections keep their selected format; older connections without a saved format keep Chat Completions. Use **Test it** to check your proxy before running an agent.

## MartLLM

[MartLLM](https://martllm.com) is a paid service that gives you many models with one key. In the manual form, open **Provider**, choose **MartLLM** under **One key for many AIs**, and paste your MartLLM API key. The base URL is filled in for you: `https://api.martllm.com/v1`. FLUJO talks to it in the OpenAI Chat Completions format.

The technical name has the form `vendor/model`, for example `deepseek/deepseek-v4.1-flash`. FLUJO loads MartLLM's model list, so you can pick a name from the suggestions. Prices are listed at [martllm.com/models](https://martllm.com/models).

MartLLM was called UberLLM until November 2026. Connections that still use an `uberllm.dev` address keep working, and FLUJO recognises them as MartLLM. Use **Test it** to check your key before running an agent.

## Codex

Codex models are discovered from the running server's workspace login instead of
a fixed model-name list. Ordinary runtimes check for stable CLI updates daily,
qualify candidates separately and retain active calls on their original version.
See [Codex model and runtime updates](codex-updates.md).

## Antigravity CLI

Model availability can differ between the Google account and a Gemini key. Older CLIs (1.4.2) left Argon out of the Gemini-key list ([CLI issue #1228](https://github.com/google-antigravity/antigravity-cli/issues/1228)); agy 1.5.22, the oldest version FLUJO now accepts, lists Argon for keys too. FLUJO displays the list the installed CLI actually offers.

Choose **Antigravity CLI** in guided setup or manual creation. FLUJO detects or installs Google’s official CLI (`agy` 1.5.22 or newer) automatically and updates an older 1.x once with Google’s own installer. Enter a Gemini API key, or sign in to Google right there. Model availability and quota depend on your account or API key.

With a Gemini API key, paste the key and connect. For your Google account, leave the key empty and use the **Google sign-in for Antigravity** box: **Sign in with Google** opens Google’s own sign-in through `agy`, and you paste the code the Antigravity page shows back into FLUJO. There is nothing to run in a terminal and nothing to tick. agy keeps the sign-in itself; FLUJO never reads or copies it. See [Signing in to Google](antigravity-runtime.md#signing-in-to-google).

Sign-in belongs to the operating-system user running the FLUJO server or worker. A sign-in on another computer or under another user does not authenticate a remote server or container. A background model request never starts a sign-in; it says to sign in instead. There is no Antigravity WinGet one-click installer. For unattended hosts, a saved Gemini API key avoids the account sign-in.

Google allows the account sign-in only for your own use. Without an API key, FLUJO never lets other apps (`/v1` model and flow calls, including `/v1/messages` and `/v1/responses`, MCP sampling) or other people on the same FLUJO use it, runs at most four Antigravity runs on it at once, and stops using it after Google suspends it. See [Staying within Google's terms](antigravity-runtime.md#staying-within-googles-terms). For shared, automated or outside-app use, give the model a Gemini API key.

The **Antigravity CLI Default** selection uses the CLI's default model. The picker loads the official CLI catalog for the selected authentication mode; an unknown headless model fails explicitly. Account and API-key model catalogs can differ. See [Google's headless CLI documentation](https://antigravity.google/docs/cli/headless/) for model selection.

FLUJO runs `agy acp` (Google's Agent Client Protocol mode) in a private agy folder of its own, one for the Google account and one per API key, and gives it only the tools configured for that FLUJO run, through FLUJO's approval checks. agy's own file, command and browsing tools are off. Personal settings, plugins, hooks, project instructions and agy conversations of your own are not used. FLUJO conversation history supplies later turns; [conversation continuation](antigravity-runtime.md#continuing-a-conversation) continues FLUJO's own agy conversation and sends only new messages. Antigravity CLI connections currently accept text; choose the Gemini native API connection for supported media inputs. Temperature and output-token controls are not forwarded to the CLI.

Workspace snapshots keep the saved model configuration and leave out agy's private folders and conversations; they never contain a sign-in. Sign in again on the destination computer before using a restored account connection. Keep credentials and authorization codes out of Git and shared evidence.
