/**
 * Capability-free markers that make a conversation part of the Persona
 * control plane. Draft targets and frozen instruction contexts are ownership
 * signals even before (or if corruption prevents) the full attribution triple
 * from being stamped.
 */
export interface PersonaConversationOwnershipMarkers {
  personaAttribution?: unknown;
  personaTargetId?: unknown;
  personaInstructionContext?: unknown;
  personaArchived?: unknown;
  /** Legacy summary/import marker. */
  personaOwned?: unknown;
}

/** The same as `isPersonaOwnedConversationState` for something read from a file, whatever it is. */
export function isPersonaConversationSnapshot(value: unknown): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const { memoryAgents } = value as { memoryAgents?: unknown };
  return isPersonaOwnedConversationState({ ...value, memoryAgents: Array.isArray(memoryAgents) ? memoryAgents : undefined });
}

/** A Persona answers next: only its dispatcher may change or continue the conversation. */
export function isAnsweredByPersona(
  state: PersonaConversationOwnershipMarkers | null | undefined,
): boolean {
  return Boolean(state && (
    Object.prototype.hasOwnProperty.call(state, 'personaAttribution')
    || Object.prototype.hasOwnProperty.call(state, 'personaTargetId')
    || Object.prototype.hasOwnProperty.call(state, 'personaInstructionContext')
    || state.personaArchived === true
    || state.personaOwned === true
  ));
}

/**
 * A Persona answers, or did: what it wrote stays in the conversation, which therefore may only be opened the way
 * a Persona's may, whoever answers now.
 */
export function isPersonaOwnedConversationState(
  state: PersonaConversationOwnershipMarkers & {
    memoryAgents?: ReadonlyArray<string | null>; meetingRoom?: { withMemory?: true };
  } | null | undefined,
): boolean {
  return isAnsweredByPersona(state) || Boolean(state?.memoryAgents?.some(persona => persona !== null) || state?.meetingRoom?.withMemory);
}
