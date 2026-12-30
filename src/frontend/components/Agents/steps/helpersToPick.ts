import type { Pickable } from '@/frontend/components/ui';
import type { Translator } from '@/frontend/i18n/core';
import type { AgentRow } from '@/shared/types/agents';
import { compareNames } from '@/utils/shared/compareNames';

/** The agents that can help this one, by name. One that cannot work yet says why. */
export const helpersToPick = (agents: readonly AgentRow[] | undefined, own: string, t: Translator): Pickable[] | undefined =>
  agents?.filter(({ id, personaId }) => id !== own && !personaId)
    .map(({ id, name, description, needsAi }) => ({ id, name, about: description, problem: needsAi ? t('agents.noAi') : undefined }))
    .toSorted((a, b) => compareNames(a.name, b.name));
