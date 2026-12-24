# Whether agy runs FLUJO's agent is told by FLUJO's own sign, never by names Google chose

FLUJO refused every agy that offered a command called `compact`, because only
agy's own agent had it. Antigravity 1.6.4 gave it to every agent, so FLUJO
refused every chat although its limits were kept.

FLUJO puts a command of its own into its private agy folder that only agy's own
agent lists (`ANTIGRAVITY_OTHER_AGENT_COMMAND`). The test starts the real agy
with an agent that does not exist and checks that FLUJO sends it nothing.

Enforced by:
- `__tests__/model/antigravityCliIntegration.test.ts`
- `__tests__/model/antigravityAcpPool.test.ts`
- `__tests__/model/antigravityAcpProfile.test.ts`
