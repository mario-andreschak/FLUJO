# An agent with memory, its tasks and its Role change at any time: the change is saved at once, and work that runs keeps what it started with

A change used to be refused or held back while the agent worked, when another
window had saved first, when making the agent was not finished, or when it was
turned off. An agent works for hours, so nobody could change it. An Activity
runs on the copies it froze when it started. That is why a change needs no
fence: the next Activity takes it.

Two windows that changed different things keep both (`mergeChanges`). For the
same field the newest counts, and what it replaced stays under "Versions"
(`personaVersions.ts`), where it can be brought back. A window that saves
sends what it started from (`before`), or nobody can tell its changes from old
text. An agent that is turned
off takes work, messages and meetings, and they wait. A Role that is deleted
leaves the agents made from it as they are.

Work that waits belongs to its chat or task: when that ends, is deleted or
starts anew, the waiting work ends in the same step, also when the agent is
turned off or busy with something else. Nothing that waits is silent: the chat
says why the agent does not answer, for every state in which it does not.

Change a Persona only through `withPersonaDomainMutation`, or through
`updatePersona` inside it: it saves the version and finishes a Persona whose
creation was interrupted. It takes the lock of the Persona, so never call it
or `finishPersonaProvisioning` while `withPersonaRuntimeLock` is held for the
same Persona. That waits for itself.

Enforced by:
- `__tests__/shared/mergeChanges.test.ts`
- `__tests__/meetings/personaReservations.test.ts`
- `__tests__/meetings/MeetingPersonaIntegration.test.ts`
- `__tests__/flow/flowDeleteInUse.test.ts`
- `__tests__/chat/conversationPatchStatus.test.ts`
- `__tests__/frontend/components/AgentTurnedOffNote.test.tsx`

Verified by:
- `__tests__/enduringAgents/personaChangesAnytime.test.ts`
- `__tests__/enduringAgents/personaWorkEnds.test.ts`
- `__tests__/enduringAgents/personaRecoveryCapture.test.ts`
- `__tests__/enduringAgents/personaAppGrants.test.ts`
- `__tests__/enduringAgents/personaDrafts.test.ts`
- `__tests__/enduringAgents/personaRecoveryRestore.test.ts`
- `docs/feature-map/steps/personas-version-bring-back.json`
