'use client';

import { useMemo } from 'react';
import isEmpty from 'lodash/isEmpty';
import { Autocomplete, MenuItem, Stack, Typography } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { flowService } from '@/frontend/services/flow';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';
import type { Agents } from '../page/useAutomationNames';
import NotRead from '../start/NotRead';
import type { AutomationDraft } from './automationDraft';
import { skillKeyOf, type MemoryAgentSkills, type Skill } from './useMemoryAgent';

export interface WorkerChoice {
  kind: 'ai' | 'agent' | 'memory';
  id: string;
  name: string;
  isOff?: boolean;
}

const GROUPS = { ai: 'chat.setup.ais', agent: 'automations.form.agents', memory: 'automations.form.withMemory' } as const;

const byName = (a: WorkerChoice, b: WorkerChoice) => a.name.localeCompare(b.name);

/** Another AI or agent does the work with what the automation was given. How an AI answers is only its own, and an agent with memory has everything itself. */
export const doneBy = ({ kind, id }: WorkerChoice, { given }: Pick<AutomationDraft, 'given'>): Partial<AutomationDraft> => {
  const { options: _ofTheOther, ...rest } = kind === 'memory' ? {} : given ?? {};
  return {
    flowId: kind === 'agent' ? id : '',
    personaId: kind === 'memory' ? id : undefined,
    modelId: kind === 'ai' ? id : undefined,
    behaviorSlotKey: undefined,
    given: isEmpty(rest) ? undefined : rest,
  };
};

export const workerOf = ({ personaId, modelId, flowId }: AutomationDraft): Pick<WorkerChoice, 'kind' | 'id'> | undefined =>
  personaId ? { kind: 'memory', id: personaId } : modelId ? { kind: 'ai', id: modelId } : flowId ? { kind: 'agent', id: flowId } : undefined;

/** Everybody a person can choose, by name, agents with memory last. */
export function useWorkerChoices({ ais = NOBODY, flows = NOBODY, withMemory = NOBODY }: Agents): WorkerChoice[] {
  return useMemo(() => [
    ...[...distinctModelNames(ais)].map(([id, name]) => ({ kind: 'ai' as const, id, name })).sort(byName),
    ...[...distinctFlowNames(flows)].map(([id, name]) => ({ kind: 'agent' as const, id, name })).sort(byName),
    ...withMemory.map(({ id, name, lifecycleState }) => ({ kind: 'memory' as const, id, name, isOff: lifecycleState === 'disabled' })).sort(byName),
  ], [ais, flows, withMemory]);
}

/** Who does the work of a new automation until somebody else is chosen: who answers a new chat, or the first agent, or the first AI. */
export function firstWorker(choices: readonly WorkerChoice[], { isLooking }: Agents, usualId: string | undefined): WorkerChoice | undefined {
  if (isLooking) return undefined;
  const ready = choices.filter(({ isOff }) => !isOff);
  return ready.find(({ id }) => id === usualId) ?? ready.find(({ kind }) => kind === 'agent') ?? ready[0];
}

const NOBODY: readonly never[] = [];

interface WhatPartProps {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
  choices: readonly WorkerChoice[];
  agents: Agents;
  /** What the chosen agent with memory can do. */
  memoryAgent: MemoryAgentSkills;
  /** The person wants to save, and there is no agent that can take on work. */
  isMissing: boolean;
}

/** Who does the work, for what, and the message it gets each time. */
export default function WhatPart({ draft, onChange, choices, agents, memoryAgent, isMissing }: WhatPartProps) {
  const { t } = useI18n();
  const { behaviorSlotKey, prompt } = draft;
  const worker = workerOf(draft);
  useHasControl('flowId', 'modelId', 'personaId', 'behaviorSlotKey', 'prompt');
  const { skills, isFailed, readAgain } = memoryAgent;
  const listed = choices.find(({ kind, id }) => kind === worker?.kind && id === worker.id);
  const selectedKey = skillKeyOf(behaviorSlotKey);
  const skill = skills?.find(({ key }) => key === selectedKey);
  const isRead = Boolean({ memory: agents.withMemory, ai: agents.ais, agent: agents.flows }[worker?.kind ?? 'agent']);
  const { value: unlisted, failure } = useReading(
    isRead && !listed && worker?.kind === 'agent' ? worker.id : null, id => flowService.getFlow(id), ['agents'],
  );
  const chosen: WorkerChoice | undefined = listed ?? (unlisted ? { kind: 'agent', id: unlisted.id, name: unlisted.name } : undefined);
  const isGone = isRead && worker && !chosen && (worker.kind !== 'agent' || unlisted === null);
  const isUnready = chosen && skills && !skill?.isReady;
  const problem = () => {
    if (isGone) return t(worker.kind === 'ai' ? 'automations.form.aiGone' : 'automations.form.agentGone');
    if (isUnready) return t('automations.form.agentNotReady');
    return isMissing ? t('automations.form.missing.agent') : undefined;
  };

  const skillName = ({ name }: Skill) => name ?? t('automations.form.mainWork');

  return (
    <Stack spacing={1.5}>
      <Autocomplete
        disableClearable={chosen !== undefined}
        loading={agents.isLooking}
        loadingText={t('common.loading')}
        noOptionsText={t(agents.flows ? 'ui.list.nothingFound' : 'automations.plan.notRead')}
        options={chosen && !listed ? [chosen, ...choices] : choices}
        value={chosen ?? null}
        groupBy={new Set(choices.map(({ kind }) => kind)).size > 1 ? ({ kind }) => t(GROUPS[kind]) : undefined}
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
        onChange={(_event, picked) => { if (picked) onChange(doneBy(picked, draft)); }}
        renderInput={params => (
          <Field
            {...params}
            label={t('chat.setup.who')}
            error={problem()}
            placeholder={agents.isLooking && !worker ? t('common.loading') : undefined}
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
          value={selectedKey ?? ''}
          onChange={({ target }) => onChange({ behaviorSlotKey: target.value || undefined })}
          slotProps={{ select: { displayEmpty: true } }}
        >
          {skills.map(item => <MenuItem key={item.key ?? ''} value={item.key ?? ''} disabled={!item.isReady}>{skillName(item)}</MenuItem>)}
        </Field>
      )}
      <Field
        multiline
        minRows={6}
        maxRows={24}
        label={t(worker?.kind === 'ai' ? 'automations.form.messageToAi' : 'automations.form.message')}
        help={t('automations.form.messageHelp')}
        value={prompt}
        onChange={({ target }) => onChange({ prompt: target.value })}
      />
    </Stack>
  );
}
