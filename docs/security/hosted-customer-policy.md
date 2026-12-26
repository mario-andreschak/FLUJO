# Hosted customer policy

Some hosts run FLUJO for their customers: one FLUJO per customer, on a machine
the host owns, reached through the host's own sign-in. Such a FLUJO must never
run on someone's personal AI subscription and must never hand a program the
whole machine. The host turns this on with one environment variable:

```sh
FLUJO_HOSTED_CUSTOMER=1
```

Set it in the environment of the FLUJO process (for example as a container or
machine secret), not in Settings → Running and limits → How FLUJO is started, so a customer cannot
switch it off. Any other non-empty value turns it on as well (`true`, `yes`,
even a typo), so a mistake never leaves it quietly off. Only no value, an empty
value or a plain "off" (`0`, `false`, `no`, `off`) leaves FLUJO as it is.

## What it turns off

- **Claude Code, Codex and Antigravity models.** These run a vendor's own
  program (`claude`, `codex` or `agy`) on this machine, made for one person's
  own sign-in. FLUJO refuses to add or save a model whose adapter is
  `claude-cli`, `codex-cli` or `antigravity-cli`, or whose provider is
  `claude-subscription`, `codex` or `antigravity-cli`. A model like this that
  was saved earlier is refused when something tries to run it: a chat or flow
  step, Test model, `/v1/chat/completions` (403 `hosted_customer_refused`), and
  every other place that calls a model, including the check that qualifies
  Codex for native runs. A fallback policy skips such a member and goes on with
  the next one. Listing these models, or refreshing the usage of their
  accounts, does not start the programs either.
- **Outside Ultrateam members.** An outside member is Claude Code or Codex with
  full access to this computer. Saving `outsideAllowed: true` through
  `PUT /api/ultrateam/settings` is refused (403), a setting saved earlier reads
  as off, a team proposal with an outside member is refused, and an existing
  team does not start its outside members: each shows the reason instead.
- **Installing Claude Code or Codex, and signing in ChatGPT or Antigravity.** The
  one-click installer (`POST /api/setup/ai-cli`) refuses `claude` and `codex`
  (403), `POST /api/model/codex/sign-in` does not start Codex (403), and
  `POST /api/model/antigravity/sign-in` does not start `agy` (403).
  Ollama can still be installed.

Every refusal says in plain words what is not available and what to use
instead: a model from an API provider, such as OpenRouter or Anthropic with an
API key. Models with an API key, local Ollama models, FLUJO helpers and
Ultrateams of FLUJO members work as before.

The switch is read on every check, so a restart with or without it takes
effect at once and nothing saved has to be changed or cleaned up.

## What it does not cover

Tool servers (MCP) still run whatever program they are set up with. A host that
must keep `claude`, `codex` or `agy` off the machine also leaves them out of
the machine's image and controls which tool servers a customer may add.
