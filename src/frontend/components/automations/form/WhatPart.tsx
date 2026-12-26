'use client';

import { useMemo } from 'react';
import { Autocomplete, MenuItem, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService } from '@/frontend/services/flow';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Persona } from '@/shared/types/enduringAgent';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import type { Agents } from '../page/useAutomationNames';
import NotRead from '../start/NotRead';
import type { AutomationDraft } from './automationDraft';
import type { MemoryAgentSkills, Skill } from './useMemoryAgent';

export interface AgentChoice {
  id: string;
  name: string;
  hasMemory: boolean;
  isOff: boolean;
}

const byName = (a: AgentChoice, b: AgentChoice) => a.name.localeCompare(b.name);

/** Every agent a person can choose, by name, those with memory last. */
export function useAgentChoices(flows: readonly Flow[], withMemory: readonly Persona[]): AgentChoice[] {
  return useMemo(() => [
    ...[...distinctFlowNames(flows)].map(([id, name]) => ({ id, name, hasMemory: false, isOff: false })).sort(byName),
    ...withMemory.map(({ id, name, lifecycleState }) => ({ id, name, hasMemory: true, isOff: lifecycleState === 'disabled' })).sort(byName),
  ], [flows, withMemory]);
}

interface WhatPartProps {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
  choices: readonly AgentChoice[];
  agents: Agents;
  /** What the chosen agent with memory can do. */
  memoryAgent: MemoryAgentSkills;
  /** The person wants to save, and there is no agent that can take on work. */
  isMissing: boolean;
}

/** Which agent, for what, and the message it gets each time. */
export default function WhatPart({ draft, onChange, choices, agents, memoryAgent, isMissing }: WhatPartProps) {
  const { t } = useI18n();
  const { personaId, behaviorSlotKey, flowId, prompt } = draft;
  const { skills, isFailed, readAgain } = memoryAgent;
  const listed = choices.find(({ id, hasMemory }) => hasMemory ? id === personaId : !personaId && id === flowId);
  const skill = skills?.find(({ key }) => key === behaviorSlotKey);
  const isRead = Boolean(personaId ? agents.withMemory : agents.flows);
  const { value: unlisted, failure } = useReading(
    isRead && !listed && !personaId && flowId ? flowId : null, id => flowService.getFlow(id), ['agents'],
  );
  const chosen = listed ?? (unlisted ? { id: unlisted.id, name: unlisted.name, hasMemory: false, isOff: false } : undefined);
  const isGone = isRead && !chosen && (Boolean(personaId) || unlisted === null);
  const isUnready = chosen && skills && !skill?.isReady;
  const problem = () => {
    if (isGone) return t('automations.form.agentGone');
    if (isUnready) return t('automations.form.agentNotReady');
    return isMissing ? t('automations.form.missing.agent') : undefined;
  };

  const skillName = ({ name }: Skill) => name ?? t('automations.form.mainWork');

  return (
    <Stack spacing={1.5}>
      <Typography component="h3" variant="h2">{t('automations.form.what')}</Typography>
      <Autocomplete
        loading={!agents.flows && !agents.isFailed}
        loadingText={t('common.loading')}
        noOptionsText={t(agents.flows ? 'ui.list.nothingFound' : 'automations.plan.notRead')}
        options={chosen && !listed ? [chosen, ...choices] : choices}
        value={chosen ?? null}
        groupBy={choices.some(({ hasMemory }) => hasMemory) ? ({ hasMemory }) => t(hasMemory ? 'automations.form.withMemory' : 'automations.form.agents') : undefined}
        getOptionKey={({ id }) => id}
        getOptionLabel={({ name }) => name}
        renderOption={({ key, ...props }, { name, isOff }) => (
          <li key={key} {...props}>
            <div>
              {name}
              {isOff && <Typography component="div" variant="body2" color="textSecondary">{t('agentPage.state.off')}</Typography>}
            </div>
          </li>
        )}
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
            error={problem()}
            help={chosen?.isOff ? t('agentPage.state.off') : undefined}
          />
        )}
      />
      {(agents.isFailed && !isRead || failure !== undefined && !chosen) && <NotRead onAgain={agents.readAgain}>{t('automations.form.agentsNotRead')}</NotRead>}
      {isFailed && <NotRead onAgain={readAgain}>{t('automations.form.skillsNotRead')}</NotRead>}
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
