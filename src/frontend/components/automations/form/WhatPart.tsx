'use client';

import { useMemo } from 'react';
import { Autocomplete, MenuItem, Stack, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Persona } from '@/shared/types/enduringAgent';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import type { AutomationDraft } from './automationDraft';
import type { MemoryAgentSkills, Skill } from './useMemoryAgent';

export interface AgentChoice {
  id: string;
  name: string;
  hasMemory: boolean;
  isReady: boolean;
}

const isReady = ({ provisioningState, lifecycleState }: Persona) => provisioningState === 'ready' && lifecycleState !== 'disabled';

/** Every agent a person can choose, those with memory last. */
export function useAgentChoices(flows: readonly Flow[], withMemory: readonly Persona[]): AgentChoice[] {
  return useMemo(() => [
    ...[...distinctFlowNames(flows)].map(([id, name]) => ({ id, name, hasMemory: false, isReady: true })),
    ...withMemory.map(persona => ({ id: persona.id, name: persona.name, hasMemory: true, isReady: isReady(persona) })),
  ], [flows, withMemory]);
}

interface WhatPartProps {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
  choices: readonly AgentChoice[];
  isLoading: boolean;
  /** What the chosen agent with memory can do. */
  memoryAgent: MemoryAgentSkills;
}

/** Which agent, for what, and the message it gets each time. */
export default function WhatPart({ draft, onChange, choices, isLoading, memoryAgent }: WhatPartProps) {
  const { t } = useI18n();
  const { personaId, behaviorSlotKey, flowId, prompt } = draft;
  const { skills, isFailed, readAgain } = memoryAgent;
  const chosen = choices.find(({ id, hasMemory }) => hasMemory ? id === personaId : !personaId && id === flowId);
  const skill = skills?.find(({ key }) => key === behaviorSlotKey);
  const isGone = !isLoading && Boolean(personaId ?? flowId) && !chosen;
  const isUnready = chosen && (!chosen.isReady || (skills && !skill?.isReady));

  const skillName = ({ name }: Skill) => name ?? t('automations.form.mainWork');

  return (
    <Stack spacing={1.5}>
      <Typography component="h3" variant="h2">{t('automations.form.what')}</Typography>
      <Autocomplete
        loading={isLoading}
        loadingText={t('common.loading')}
        noOptionsText={t('ui.list.nothingFound')}
        options={choices}
        value={chosen ?? null}
        groupBy={choices.some(({ hasMemory }) => hasMemory) ? ({ hasMemory }) => t(hasMemory ? 'automations.form.withMemory' : 'automations.form.agents') : undefined}
        getOptionKey={({ id }) => id}
        getOptionLabel={({ name }) => name}
        getOptionDisabled={choice => !choice.isReady}
        isOptionEqualToValue={(option, value) => option.id === value.id}
        onChange={(_event, picked) => onChange({
          flowId: picked && !picked.hasMemory ? picked.id : '',
          personaId: picked?.hasMemory ? picked.id : undefined,
          behaviorSlotKey: undefined,
        })}
        renderInput={params => (
          <Field
            {...params}
            label={t('automations.form.agent')}
            error={isGone ? t('automations.form.agentGone') : isUnready ? t('automations.form.agentNotReady') : undefined}
          />
        )}
      />
      {isFailed && (
        <Typography role="alert" variant="body2" color="error">
          {t('automations.form.skillsNotRead')} <QuietButton size="small" onClick={readAgain}>{t('common.tryAgain')}</QuietButton>
        </Typography>
      )}
      {skills && skills.length > 1 && (
        <Field
          select
          label={t('automations.form.skill')}
          help={skill?.description}
          value={behaviorSlotKey ?? ''}
          onChange={({ target }) => onChange({ behaviorSlotKey: target.value || undefined })}
          slotProps={{ select: { displayEmpty: true } }}
        >
          {skills.map(item => <MenuItem key={item.key ?? ''} value={item.key ?? ''} disabled={!item.isReady}>{skillName(item)}</MenuItem>)}
        </Field>
      )}
      <Field
        multiline
        minRows={3}
        label={t('automations.form.message')}
        help={t('automations.form.messageHelp')}
        value={prompt}
        onChange={({ target }) => onChange({ prompt: target.value })}
      />
    </Stack>
  );
}
