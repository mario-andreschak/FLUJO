# FLUJO's private Antigravity profile pins every agy default that can skip FLUJO's approvals: its own agent without native tools, `toolPermission: request-review`, the default mode; never `always-proceed`

agy 1.5.22 ignores permission allow and deny rules in ACP mode but honours
`toolPermission`, and an unknown `--agent` name silently falls back to the
default agent with every native tool. FLUJO writes its agent and settings
before every start, checks they are exact, switches a session back to the
default mode, and stops a session whose command list shows agy's default agent.

Enforced by:
- `__tests__/model/antigravityAcpProfile.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
