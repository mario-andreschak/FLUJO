import type { ModelSwitch } from '@/backend/services/model/goneModels';
import type { ChangedPlaces } from '@/shared/types/chatPage';
import type { Persona } from '@/shared/types/enduringAgent';
import type { PlannedExecution } from '@/shared/types/plannedExecution';

/** How something was, and what became of it. Undo compares with that, so what somebody changed since stays. */
interface Change<Kind extends string, What> {
  kind: Kind;
  id: string;
  name: string;
  before: What;
  changed: What;
}

export type AutomationChange = Change<'automation', PlannedExecution>;
/** What an agent with memory works with. */
export type CompositionChange = Change<'memory', Persona['composition']>;
/** The helpers that the changed steps of an agent start, by the id of the step. */
export type HelpersChange = Change<'agent', Record<string, object>>;

/** The model and its settings in the connection of an AI. */
export type AiChange = Change<'ai', ModelSwitch['before']>;

/** Everything Undo needs to know of one change. It is saved, so that Undo also works after a restart. */
export type PutBack = AutomationChange | CompositionChange | HelpersChange | AiChange;

/** What works with something else now, and why the rest could not be changed. */
export interface Replaced extends ChangedPlaces {
  putBack: PutBack[];
  error?: string;
}
