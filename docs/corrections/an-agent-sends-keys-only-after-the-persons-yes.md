# An agent's copy to another machine sends keys only after the person's yes, and its changes there can be taken back

An agent may change the person's other machines (#1917). `fleet_copy` always
says that an agent asks (`agent` in the copy request). FLUJO then asks the
person itself, after it knows which keys would travel, whatever the chat's
approval setting is; with nobody to ask, nothing leaves. On the other machine
the change is noted as this machine's work even when the link lets it act as
the person, because the person there did not make it. What a copy replaces
apart from the item itself, such as memories, belongs into that note too.

Enforced by:
- `__tests__/fleet/fleetAgentChanges.test.ts`
- `__tests__/fleet/fleetPersonaCopy.test.ts`
