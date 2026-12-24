/** Something a person sets on an agent with memory or on one of its tasks. */
export const PERSONA_VERSION_FIELDS = [
  'name', 'mission', 'presentation', 'roleVersionId', 'autonomyLevel', 'interruptionPolicy',
  'coreBinding', 'behaviors', 'apps',
] as const;
export const PERSONA_TASK_VERSION_FIELDS = [
  'title', 'description', 'nextAction', 'deadline', 'priority', 'dependencyIds', 'successCriteria', 'goalPlan',
] as const;
export type PersonaVersionField = typeof PERSONA_VERSION_FIELDS[number];
export type PersonaTaskVersionField = typeof PERSONA_TASK_VERSION_FIELDS[number];

/** How it was until somebody changed it. */
export interface PersonaVersion {
  id: string;
  changedAt: number;
  /** Who changed it, when several people use this FLUJO. */
  changedBy?: string;
  fields: Array<{ field: PersonaVersionField | PersonaTaskVersionField; text?: string }>;
}

export interface PersonaVersionPage {
  /** Newest first. */
  versions: PersonaVersion[];
  /** Pass it as `before` for the ones before these; null at the very first. */
  older: number | null;
}
