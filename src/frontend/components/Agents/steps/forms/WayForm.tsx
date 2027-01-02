'use client';

import type { Edge } from '@xyflow/react';
import { Checkbox, FormControlLabel, FormGroup, Stack } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { CheckedField, Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  EDGE_CONDITION_KINDS, EDGE_CONDITION_TARGETS, VALUELESS_CONDITION_KINDS, VARIABLE_SOURCES,
  defaultConditionTarget, isEdgeCondition, isRegexCompilable,
  type EdgeCondition, type EdgeConditionKind, type EdgeConditionTarget, type VariableSource,
} from '@/utils/shared/edgeConditions';
import type { FlowNode } from '@/shared/types/flow';
import { useAgentEditor, withoutEmpty } from '../editor';
import { ownWaysOf, withWordsOfWay } from '../instructions';
import { helpersOf, withChoicesInInstructions } from '../stepEdits';
import { stepName } from '../stepWords';
import { useGoals } from '../useGoals';
import { moveWay } from '../wayEdits';
import { Choice } from './parts';

/** Lets the way lead somewhere else, with the same rule. */
function LeadsTo({ edge, from }: { edge: Edge; from: FlowNode }) {
  const { t } = useI18n();
  const { agent, change, open } = useAgentEditor();
  const goals = useGoals(from, edge.id);
  const isEnd = agent.nodes.some(({ id, data }) => id === edge.target && data.type === 'finish');
  return (
    <Choice
      label={t('agentBuild.way.leadsTo')}
      value={isEnd ? 'end' : edge.target}
      options={goals.map(({ key, label }) => ({ value: key, label }))}
      onChange={next => {
        const goal = goals.find(({ key }) => key === next)?.goal;
        if (!goal) return;
        const moved = moveWay(agent, edge.id, goal);
        change(() => moved.agent);
        open(moved.edge?.id);
      }}
    />
  );
}

/** When the agent takes this way. Without a rule an AI decides, and after any other step it is the way for everything else. */
export default function WayForm({ edge }: { edge: Edge }) {
  const { t } = useI18n();
  const { agent, apps, change } = useAgentEditor();
  const { condition: stored, bidirectional } = (edge.data ?? {}) as { condition?: unknown; bidirectional?: boolean };
  const rule = isEdgeCondition(stored) ? stored : undefined;
  const nodeOf = (id: string) => agent.nodes.find(node => node.id === id);
  const usual = defaultConditionTarget(nodeOf(edge.source)?.data.type);
  const target = rule?.target ?? usual;
  const source = nodeOf(edge.source);
  const isAi = source?.data.type === 'process';
  const isToHelper = [[edge.source, edge.target], [edge.target, edge.source]].some(([id, helper]) => helpersOf(agent, id).some(node => node.id === helper));
  const decidedByAi = [[edge.source, edge.target], ...(bidirectional ? [[edge.target, edge.source]] : [])].flatMap(([from, to]) => {
    const [step, next] = [nodeOf(from), nodeOf(to)];
    if (!next || step?.data.type !== 'process') return [];
    const words = ownWaysOf(agent, step).find(way => way.to === next)?.words;
    return words || !rule || from !== edge.source ? [{ from, next, words }] : [];
  });

  const store = (next: EdgeCondition | undefined) => change(current => withChoicesInInstructions(current, {
    ...current,
    edges: current.edges.map(item => {
      if (item.id !== edge.id) return item;
      const { condition: _old, ...data } = item.data ?? {};
      return { ...item, data: next ? { ...data, condition: next } : data };
    }),
  }), `${edge.id}:rule`);
  const set = (patch: Partial<EdgeCondition>) => {
    if (rule) store(withoutEmpty({ ...rule, ...patch }));
  };
  useHasControl(!isToHelper && (stored === undefined || rule !== undefined) && 'data.condition');
  const needsValue = rule && !VALUELESS_CONDITION_KINDS.includes(rule.kind);

  return (
    <Stack spacing={2.5}>
      {!isToHelper && !bidirectional && source && (
        <LeadsTo edge={edge} from={source} />
      )}
      {!isToHelper && (
        <Choice<EdgeConditionKind | 'otherwise'>
          label={t('agentEdit.way.when')}
          value={rule?.kind ?? 'otherwise'}
          options={(['otherwise', ...EDGE_CONDITION_KINDS] as const).map(value => ({ value, label: t(`agentEdit.way.${isAi && value === 'otherwise' ? 'ai' : value}`) }))}
          onChange={kind => {
            if (kind === 'otherwise') store(undefined);
            else if (rule) set({ kind, value: VALUELESS_CONDITION_KINDS.includes(kind) ? undefined : rule.value });
            else store({ kind });
          }}
        />
      )}
      {decidedByAi.map(({ from, next, words = '' }) => (
        <Field
          key={from}
          label={t('agentEdit.way.to', { name: stepName(next, t, apps) })}
          help={t('agentEdit.way.to.help')}
          value={words}
          onChange={event => change(current => withWordsOfWay(current, from, next.id, event.target.value), `${edge.id}:${from}`)}
        />
      ))}
      {rule && rule.kind !== 'always' && (
        <>
          {needsValue && (
            <CheckedField<string>
              key={rule.kind}
              label={t('agentEdit.way.value')}
              help={rule.value ? undefined : t('agentEdit.way.value.needed')}
              wrong={t('agentEdit.way.pattern.wrong')}
              shown={rule.value ?? ''}
              read={value => rule.kind !== 'regex' || isRegexCompilable(value) ? value : null}
              onChange={value => set({ value })}
            />
          )}
          <Choice<EdgeConditionTarget>
            label={t('agentEdit.way.look')}
            value={target}
            options={EDGE_CONDITION_TARGETS.map(value => ({ value, label: t(`agentEdit.way.look.${value}`) }))}
            onChange={next => set({ target: next === usual ? undefined : next, ...(next === 'variable' ? {} : { variable: undefined, from: undefined }) })}
          />
          {target === 'variable' && (
            <>
              <Field label={t('agentEdit.saved.name')} help={t('agentEdit.way.name.help')} value={rule.variable ?? ''} onChange={event => set({ variable: event.target.value.trim() })} />
              <Choice<VariableSource | ''>
                label={t('agentEdit.way.source')}
                value={typeof rule.from === 'string' ? rule.from : ''}
                options={[{ value: '', label: t('agentEdit.way.source.any') }, ...VARIABLE_SOURCES.map(value => ({ value, label: t(`agentEdit.way.source.${value}`) }))]}
                onChange={from => set({ from: from || undefined })}
              />
            </>
          )}
          <FormGroup>
            {needsValue && <FormControlLabel label={t('agentEdit.way.ignoreCase')} control={<Checkbox checked={rule.ignoreCase === true} onChange={(_event, isOn) => set({ ignoreCase: isOn || undefined })} />} />}
            <FormControlLabel label={t('agentEdit.way.negate')} control={<Checkbox checked={rule.negate === true} onChange={(_event, isOn) => set({ negate: isOn || undefined })} />} />
          </FormGroup>
        </>
      )}
    </Stack>
  );
}
