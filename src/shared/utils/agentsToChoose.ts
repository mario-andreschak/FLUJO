interface MaybePart {
  personaOwnership?: object;
}

/** An agent of its own. The inner parts of an agent with memory do their work only through that agent. */
export type AgentToChoose<T> = T & { personaOwnership?: undefined };

/** The agents a person, or an automation, can choose. */
export const agentsToChoose = <T extends MaybePart>(agents: readonly T[]): AgentToChoose<T>[] =>
  agents.filter((agent): agent is AgentToChoose<T> => !agent.personaOwnership);
