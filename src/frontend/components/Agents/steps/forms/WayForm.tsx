'use client';

import type { Edge } from '@xyflow/react';
import { Checkbox, FormControlLabel, FormGroup, Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  EDGE_CONDITION_KINDS, EDGE_CONDITION_TARGETS, VALUELESS_CONDITION_KINDS, VARIABLE_SOURCES,
  defaultConditionTarget, isEdgeCondition, isRegexCompilable,
  type EdgeCondition, type EdgeConditionKind, type EdgeConditionTarget, type VariableSource,
} from '@/utils/shared/edgeConditions';
import { useAgentEditor } from '../editor';
import { CheckedField, Choice } from './parts';

/** When the agent takes this way. Without a rule it is the one for everything else. */
export default function WayForm({ edge }: { edge: Edge }) {
  const { t } = useI18n();
  const { agent, change } = useAgentEditor();
  const stored = (edge.data as { condition?: unknown } | undefined)?.condition;
  const rule = isEdgeCondition(stored) ? stored : undefined;
  const usual = defaultConditionTarget(agent.nodes.find(({ id }) => id === edge.source)?.data.type);
  const target = rule?.target ?? usual;

  const store = (next: EdgeCondition | undefined) => change(current => ({
    ...current,
    edges: current.edges.map(item => {
      if (item.id !== edge.id) return item;
      const { condition: _old, ...data } = item.data ?? {};
      return { ...item, data: next ? { ...data, condition: next } : data };
    }),
  }), `${edge.id}:rule`);
  const set = (patch: Partial<EdgeCondition>) => {
    if (rule) store(Object.fromEntries(Object.entries({ ...rule, ...patch }).filter(([, value]) => value !== undefined)) as unknown as EdgeCondition);
  };
  const needsValue = rule && !VALUELESS_CONDITION_KINDS.includes(rule.kind);

  return (
    <Stack spacing={2.5}>
      <Choice<EdgeConditionKind | 'otherwise'>
        label={t('agentPage.way.when')}
        value={rule?.kind ?? 'otherwise'}
        options={(['otherwise', ...EDGE_CONDITION_KINDS] as const).map(value => ({ value, label: t(`agentPage.way.${value}`) }))}
        onChange={kind => {
          if (kind === 'otherwise') store(undefined);
          else if (rule) set({ kind, value: VALUELESS_CONDITION_KINDS.includes(kind) ? undefined : rule.value });
          else store({ kind });
        }}
      />
      {rule && rule.kind !== 'always' && (
        <>
          {needsValue && (
            <CheckedField<string>
              key={rule.kind}
              label={t('agentPage.way.value')}
              help={rule.value ? undefined : t('agentPage.way.value.needed')}
              wrong={t('agentPage.way.pattern.wrong')}
              shown={rule.value ?? ''}
              read={value => rule.kind !== 'regex' || isRegexCompilable(value) ? value : null}
              onChange={value => set({ value })}
            />
          )}
          <Choice<EdgeConditionTarget>
            label={t('agentPage.way.look')}
            value={target}
            options={EDGE_CONDITION_TARGETS.map(value => ({ value, label: t(`agentPage.way.look.${value}`) }))}
            onChange={next => set({ target: next === usual ? undefined : next, ...(next === 'variable' ? {} : { variable: undefined, from: undefined }) })}
          />
          {target === 'variable' && (
            <>
              <Field label={t('agentPage.saved.name')} help={t('agentPage.way.name.help')} value={rule.variable ?? ''} onChange={event => set({ variable: event.target.value.trim() })} />
              <Choice<VariableSource | ''>
                label={t('agentPage.way.source')}
                value={typeof rule.from === 'string' ? rule.from : ''}
                options={[{ value: '', label: t('agentPage.way.source.any') }, ...VARIABLE_SOURCES.map(value => ({ value, label: t(`agentPage.way.source.${value}`) }))]}
                onChange={from => set({ from: from || undefined })}
              />
            </>
          )}
          <FormGroup>
            {needsValue && <FormControlLabel label={t('agentPage.way.ignoreCase')} control={<Checkbox checked={rule.ignoreCase === true} onChange={(_event, isOn) => set({ ignoreCase: isOn || undefined })} />} />}
            <FormControlLabel label={t('agentPage.way.negate')} control={<Checkbox checked={rule.negate === true} onChange={(_event, isOn) => set({ negate: isOn || undefined })} />} />
          </FormGroup>
        </>
      )}
    </Stack>
  );
}
