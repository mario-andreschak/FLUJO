# An update of saved agents is not an edit

FLUJO keeps an accepted improvement, a chosen earlier version and a "Improve agents"
version by the hash of the agent it came from. When FLUJO starts to write a value
into saved agents that they always meant (`per-visit` for a step that calls another
agent), the hash must stay the same, or every such agent looks edited by hand and
goes back to its old instructions. Leave the value out of the hash and of immutable
versions (`withoutPerVisitScopes` in `src/shared/utils/subflowSessions.ts`), and keep
accepting versions that were stored with it.

Enforced by:
- `__tests__/harness/profiles.test.ts`

Verified by:
- `__tests__/enduringAgents/versionsSurviveSavedSessionScopes.test.ts`
