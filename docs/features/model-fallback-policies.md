# Model fallback policies

When a model reaches a usage limit or its provider is unavailable, a fallback policy tries another saved model in the order you choose. Configure the policy once and select it in the normal model picker for a Process, agent, or AI operation. Each member uses its own saved provider, adapter, credentials, temperature, reasoning settings and output-token limit. Explicit caller token/temperature overrides take precedence.

## One stand-in

The shortest way needs no policy: open an AI on **AI models** and choose another one under **When it cannot answer**. When its plan is used up, the service is down or no answer comes, the other AI answers, as long as no answer has begun and no app was used. The chat shows which AI answered. The stand-in must be allowed wherever the first AI is used, and it does not pass on to its own stand-in.

## UI

Open **AI models → Add an AI → First this, then that** (offered once two AIs are saved). It becomes an entry of the same list. Its details show the order; the arrows change it, **Add one more** adds an AI, and the first one is asked first. Under **Technical details** choose when the next one answers, how long one that failed is left out, and the name other programs use, such as `production`. Deleting an AI that a policy uses is allowed: the policy goes on with the others.

Policies contain no API keys. Members must exist in the same workspace. Chains contain 2–8 unique models; nested policies are rejected. Workspace snapshots carry policies in `db/models.json` with the ordinary model records.

## API

Create and update policies through the existing `POST /api/model` and `PUT /api/model/{id}` endpoints. List/delete them through the same model CRUD API. Normal authentication, encryption-unlock and workspace selection apply.

```json
{
  "id": "production-policy",
  "name": "policy/production",
  "displayName": "Resilient production",
  "ApiKey": "",
  "fallbackPolicy": {
    "modelIds": ["saved-primary-id", "saved-backup-id"],
    "triggers": ["rate_limit", "unavailable", "timeout"],
    "cooldownSeconds": 60
  }
}
```

`GET /v1/models` advertises `policy/production`. Invoke it with any OpenAI-compatible client pointed at FLUJO:

```json
{
  "model": "policy/production",
  "messages": [{ "role": "user", "content": "Hello" }]
}
```

Successful responses include the provider model actually used in `model`, plus a credential-free `flujo_routing` receipt:

```json
{
  "policyId": "production-policy",
  "selectedModelId": "saved-backup-id",
  "attempts": [
    { "modelId": "saved-primary-id", "outcome": "failed", "reason": "rate_limit" },
    { "modelId": "saved-backup-id", "outcome": "completed" }
  ]
}
```

The receipt is also included in the direct endpoint's emulated SSE chunks. When all eligible members fail or are cooling down, the endpoint returns HTTP 503 with `fallback_exhausted` and a receipt. Direct API completions keep client-owned tool execution across members, including subscription agents, and skip members that do not support tools. Process execution retains FLUJO's existing tool loop, approval gates and execution fences. Its provider statistics and model-turn inspector attribute dispatches to the actual member.

## Limit a flow to certain models

A policy can send a request to any of its members. To keep a flow's data with models you have checked, list them on the flow. See [Allowed models](./flows/README.md#limit-a-flow-to-certain-models). A policy is only usable by such a flow if every member is on the list.

## Failure boundaries

- Limits: HTTP 429 and explicit rate/session/usage/quota exhaustion signatures.
- Unavailability: HTTP 5xx, provider overload and recognized connection/DNS failures.
- Timeouts: HTTP 408/504 and recognized transport timeout errors. Policies use each adapter's existing timeout; they do not impose a new wall-clock timeout.
- Cancellation, execution-authority loss, budget denial, authentication errors, context errors and malformed requests remain terminal.
- Fallback stops after any streamed output, transcript message, tool dispatch/progress/approval activity, local tool execution, or consumed steering input. It never restarts a whole flow or replays tool effects.
- Known incompatible tools/image/audio input cause a member to be skipped; canonical input is preserved. Unknown capabilities remain eligible and provider validation errors stay terminal.
- Native Claude/Codex sessions are not resumed through policies, preventing one member from inheriting another member's private session state.

Cooldowns are scoped to the workspace and policy within the running server. They expire automatically and invalidate when policy/member configuration changes. `Retry-After` can extend the configured cooldown, bounded to one hour. Restarting the server clears cooldowns. This is a local availability optimization, not a distributed quota ledger or spending authorization. Every Process member rechecks the execution dispatch hook before calling its provider. Existing SDK transport retry behavior remains in effect; the Process handler does not restart a policy through its outer session-limit retry loop.

Weighted routing, latency optimization, nested policies and package-registry export/import of policies are outside this feature. Package schema validation rejects unsupported policy exports; full workspace snapshots preserve them.

## Research and design

[Requesty routing](https://www.requesty.ai/product/routing) demonstrates named aliases with ordered failover on provider limits/outages. Its [policy overview](https://www.requesty.ai/blog/routing-policies-for-agents) describes editing the strategy without changing callers. [OpenRouter's fallback documentation](https://openrouter.ai/docs/guides/routing/model-fallbacks) provides ordered candidates and reports the selected model.

FLUJO implements this at its existing `getCompletionAdapter` seam rather than adding a gateway dependency. The deliberately narrower retry boundary preserves the execution engine's no-output/no-side-effect replay contract. Policies share model storage and pickers, keeping credentials, API usage and workspace snapshots within established FLUJO behavior.

See UI screenshots and HTTP acceptance evidence.
