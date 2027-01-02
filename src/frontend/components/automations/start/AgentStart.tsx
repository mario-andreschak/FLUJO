'use client';

import { useMemo } from 'react';
import { Autocomplete, Checkbox, FormControlLabel, FormGroup, FormLabel, MenuItem, Stack, Typography } from '@mui/material';
import isEqual from 'lodash/isEqual';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Fold, NumberField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { Flow } from '@/frontend/types/flow/flow';
import type { Persona } from '@/shared/types/enduringAgent';
import type { AgentToChoose } from '@/shared/utils/agentsToChoose';
import type { FlowEventTriggerConfig } from '@/shared/types/plannedExecution';
import { distinctFlowNames } from '@/utils/shared/distinctNames';
import { buildTopicEmitterIndex } from '@/shared/utils/signalTopics';
import NotRead from './NotRead';
import { useOtherAutomations } from './useOtherAutomations';

type Watched = 'flowId' | 'executionId' | 'topic';

interface Choice { id: string; name: string; source: FlowEventTriggerConfig['source']; group?: string }

const ENDS = ['completed', 'error'] as const;
const CHAIN_LIMIT = 100;

const EMPTY: Record<Watched, FlowEventTriggerConfig['source']> = { flowId: { flowId: '' }, executionId: { executionId: '' }, topic: { topic: '' } };

const NO_FLOWS: readonly AgentToChoose<Flow>[] = [];
const NOBODY: readonly Persona[] = [];

const watchedOf = ({ source }: FlowEventTriggerConfig): Watched =>
  source.topic !== undefined ? 'topic' : source.executionId !== undefined ? 'executionId' : 'flowId';

interface AgentStartProps {
  config: FlowEventTriggerConfig;
  onChange: (config: FlowEventTriggerConfig) => void;
  /** Missing until they are read. */
  flows?: readonly AgentToChoose<Flow>[];
  withMemory?: readonly Persona[];
  /** The automation being changed: it cannot wait for itself. */
  currentExecutionId?: string;
}

/** Which signals exist, and who sends each. */
function SignalField({ topic, flows, others, onPick }: {
  topic: string;
  flows: readonly AgentToChoose<Flow>[];
  others: readonly PlannedExecutionListEntry[];
  onPick: (topic: string) => void;
}) {
  const { t, formatList } = useI18n();
  const senders = useMemo(() => buildTopicEmitterIndex([...flows]), [flows]);
  const topics = useMemo(() => {
    const awaited = others.flatMap(({ execution: { trigger } }) => trigger.type === 'flow-event' && trigger.source.topic?.trim() ? [trigger.source.topic.trim()] : []);
    return [...new Set([...senders.keys(), ...awaited])].sort((a, b) => a.localeCompare(b));
  }, [senders, others]);
  const aboutSignal = (name: string) => {
    const agents = [...new Set(senders.get(name)?.map(({ flowName, flowId }) => flowName || flowId))];
    const started = others.flatMap(({ execution }) => execution.trigger.type === 'flow-event' && execution.trigger.source.topic?.trim() === name ? [execution.name] : []);
    return [
      agents.length ? t('automations.start.signalFrom', { agents: formatList(agents) }) : t('automations.start.signalFromNobody'),
      started.length ? t('automations.start.signalStarts', { automations: formatList(started) }) : undefined,
    ].filter(Boolean).join(' ');
  };
  return (
    <Autocomplete
      freeSolo
      options={topics}
      inputValue={topic}
      onInputChange={(_event, text) => onPick(text)}
      renderOption={({ key, ...props }, name) => (
        <li key={key} {...props}>
          <Stack sx={{ minWidth: 0 }}>
            <Typography sx={{ overflowWrap: 'anywhere' }}>{name}</Typography>
            <Typography variant="body2" color="textSecondary">{aboutSignal(name)}</Typography>
          </Stack>
        </li>
      )}
      renderInput={params => <Field {...params} label={t('automations.start.signal')} help={topic.trim() ? aboutSignal(topic.trim()) : t('automations.start.signalHelp', { step: t('agentEdit.kind.signal') })} />}
    />
  );
}

/** Which other agent, automation or signal to wait for. */
export default function AgentStart({ config, onChange, flows = NO_FLOWS, withMemory = NOBODY, currentExecutionId }: AgentStartProps) {
  const { t } = useI18n();
  const { others, isLoading, isFailed, readAgain } = useOtherAutomations(currentExecutionId);
  const watched = watchedOf(config);
  useHasControl('trigger.outputMatch.contains');
  const { source, on = [] } = config;
  const agents = useMemo<Choice[]>(() => [
    ...[...distinctFlowNames(flows.filter(({ id }) => id))].map(([id, name]) => ({ id, name, source: { flowId: id }, group: t('automations.form.agents') })),
    ...withMemory.map(({ id, name }) => ({ id, name, source: { personaId: id }, group: t('automations.form.withMemory') })),
  ], [flows, withMemory, t]);
  const choices: Choice[] = watched === 'executionId' ? others.map(({ execution: { id, name } }) => ({ id, name, source: { executionId: id } })) : agents;
  const chosen = choices.find(choice => isEqual(choice.source, source)) ?? agents.find(({ name }) => name === source.flowName);

  return (
    <Stack useFlexGap spacing={1.5}>
      <Field select label={t('automations.start.waitFor')} value={watched} onChange={({ target }) => onChange({ ...config, source: EMPTY[target.value as Watched] })}>
        <MenuItem value="flowId">{t('automations.start.waitFor.agent')}</MenuItem>
        <MenuItem value="executionId">{t('automations.start.waitFor.automation')}</MenuItem>
        <MenuItem value="topic">{t('automations.start.waitFor.signal')}</MenuItem>
      </Field>
      {watched === 'topic' ? (
        <SignalField topic={source.topic ?? ''} flows={flows} others={others} onPick={topic => onChange({ ...config, source: { topic } })} />
      ) : (
        <>
          <Autocomplete
            key={watched}
            loading={watched === 'executionId' ? isLoading : flows === NO_FLOWS}
            loadingText={t('common.loading')}
            noOptionsText={t(watched === 'executionId' && isFailed ? 'automations.plan.notRead' : 'ui.list.nothingFound')}
            options={choices}
            groupBy={watched === 'flowId' && withMemory.length > 0 ? ({ group = '' }) => group : undefined}
            value={chosen ?? null}
            getOptionKey={({ id }) => id}
            getOptionLabel={({ name }) => name}
            isOptionEqualToValue={(option, value) => option.id === value.id}
            onChange={(_event, picked) => onChange({ ...config, source: picked?.source ?? EMPTY[watched] })}
            renderInput={params => <Field {...params} label={t(watched === 'executionId' ? 'automations.start.otherAutomation' : 'automations.start.otherAgent')} />}
          />
          {watched === 'executionId' && isFailed && <NotRead onAgain={readAgain}>{t('automations.page.notRead')}</NotRead>}
          <div role="group" aria-label={t('automations.start.ends')}>
            <FormLabel component="p" sx={{ m: 0, color: 'text.primary', fontWeight: 570 }}>{t('automations.start.ends')}</FormLabel>
            <FormGroup row>
              {ENDS.map(end => (
                <FormControlLabel
                  key={end}
                  control={(
                    <Checkbox
                      checked={on.includes(end)}
                      onChange={({ target }) => onChange({ ...config, on: ENDS.filter(item => item === end ? target.checked : on.includes(item)) })}
                    />
                  )}
                  label={t(`automations.start.ends.${end}`)}
                />
              ))}
            </FormGroup>
          </div>
        </>
      )}
      <Typography variant="body2" color="textSecondary">{t('automations.start.agentHelp')}</Typography>
      <Fold title={t('automations.start.agentFold')} defaultOpen={Boolean(config.outputMatch) || config.maxChainDepth !== undefined || config.minIntervalMs !== undefined}>
        <Stack useFlexGap spacing={1.5}>
          <Field
            label={t('automations.start.contains')}
            help={t('automations.start.containsHelp')}
            value={config.outputMatch?.contains ?? ''}
            onChange={({ target }) => {
              const match = { ...config.outputMatch, contains: target.value || undefined };
              onChange({ ...config, outputMatch: match.contains || match.regex ? match : undefined });
            }}
          />
          <NumberField
            label={t('automations.start.chain')}
            help={t('automations.start.chainHelp')}
            placeholder={String(CHAIN_LIMIT)}
            value={config.maxChainDepth}
            min={1}
            wrong={t('automations.start.notANumber')}
            onNumber={links => onChange({ ...config, maxChainDepth: links === null ? undefined : Math.floor(links) })}
          />
          <NumberField
            label={t('automations.start.pauseBetween')}
            help={t('automations.start.pauseBetweenHelp')}
            value={config.minIntervalMs === undefined ? undefined : config.minIntervalMs / 1000}
            min={0}
            wrong={t('automations.start.notANumber')}
            onNumber={seconds => onChange({ ...config, minIntervalMs: seconds === null ? undefined : seconds * 1000 })}
          />
        </Stack>
      </Fold>
    </Stack>
  );
}
