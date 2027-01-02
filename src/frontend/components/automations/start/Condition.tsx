'use client';

import { Autocomplete, FormControlLabel, Stack, Switch, Typography } from '@mui/material';
import { Field, NumberField } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import type { AgentToChoose } from '@/shared/utils/agentsToChoose';
import type { AutomationAiGate } from '@/shared/types/plannedExecution';
import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';
import NotRead from './NotRead';
import { useModelChoices } from './useModelChoices';

const CHECKS_A_DAY = 500;
const AGENT_ANSWERS = { yes: '{"fire": true}', no: '{"fire": false}' };

type Checker = { kind: 'llm-gate' | 'flow-gate'; id: string; name: string };

interface ConditionProps {
  condition: AutomationAiGate | null;
  onChange: (condition: AutomationAiGate | null) => void;
  flows: readonly AgentToChoose<Flow>[];
}

const checkerIdOf = (condition: AutomationAiGate) => condition.mode === 'llm-gate' ? condition.modelId : condition.flowId;

/** Lets an AI model or an agent say yes before the automation starts. */
export default function Condition({ condition, onChange, flows }: ConditionProps) {
  const { t } = useI18n();
  const models = useModelChoices(condition !== null);
  const checkers: Checker[] = [
    ...[...distinctModelNames(models.value ?? [])].map(([id, name]) => ({ kind: 'llm-gate' as const, id, name })),
    ...[...distinctFlowNames(flows)].map(([id, name]) => ({ kind: 'flow-gate' as const, id, name })),
  ];
  const checker = condition && checkers.find(({ kind, id }) => kind === condition.mode && id === checkerIdOf(condition));
  const isGone = condition && checkerIdOf(condition) && !checker && (condition.mode === 'llm-gate' ? models.value : flows.length > 0);

  return (
    <Stack useFlexGap spacing={1.5}>
      <FormControlLabel
        control={(
          <Switch
            checked={condition !== null}
            onChange={({ target }) => onChange(target.checked ? { mode: 'llm-gate', condition: '', modelId: '' } : null)}
          />
        )}
        label={t('automations.start.onlyIf')}
      />
      {condition && (
        <>
          <Typography variant="body2" color="textSecondary">{t('automations.start.onlyIf.runNow', { button: t('automations.page.runNow') })}</Typography>
          <Field
            multiline
            minRows={2}
            label={t('automations.start.condition')}
            help={t('automations.start.conditionHelp')}
            value={condition.condition}
            onChange={({ target }) => onChange({ ...condition, condition: target.value })}
          />
          <Autocomplete
            loading={!models.value && !models.failure}
            noOptionsText={t('ui.list.nothingFound')}
            options={checkers}
            value={checker ?? null}
            groupBy={({ kind }) => t(kind === 'llm-gate' ? 'automations.start.checker.models' : 'automations.start.checker.agents')}
            getOptionKey={({ kind, id }) => `${kind}:${id}`}
            getOptionLabel={({ name }) => name}
            isOptionEqualToValue={(option, value) => option.id === value.id && option.kind === value.kind}
            onChange={(_event, picked) => {
              const kept = { condition: condition.condition, maxCallsPerDay: condition.maxCallsPerDay };
              onChange(picked?.kind === 'flow-gate' ? { ...kept, mode: 'flow-gate', flowId: picked.id } : { ...kept, mode: 'llm-gate', modelId: picked?.id ?? '' });
            }}
            renderInput={params => (
              <Field {...params} label={t('automations.start.checker')} error={isGone ? t('automations.start.checkerGone') : undefined} help={condition.mode === 'flow-gate' ? t('automations.start.checkerAgentHelp', AGENT_ANSWERS) : t('automations.start.checkerHelp')} />
            )}
          />
          {Boolean(models.failure) && !models.value && <NotRead onAgain={models.readAgain}>{t('models.error.description')}</NotRead>}
          <NumberField
            label={t('automations.start.checksADay')}
            help={t('automations.start.checksADayHelp')}
            value={condition.maxCallsPerDay ?? CHECKS_A_DAY}
            min={1}
            wrong={t('automations.start.notANumber')}
            onNumber={checks => onChange({ ...condition, maxCallsPerDay: checks === null ? undefined : Math.floor(checks) })}
          />
        </>
      )}
    </Stack>
  );
}
