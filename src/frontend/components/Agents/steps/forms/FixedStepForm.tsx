'use client';

import { useState } from 'react';
import { Box, FormHelperText, Stack, Typography } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { CheckedField, Field, Fold, Group, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FlowNode } from '@/shared/types/flow';
import { decisionRuleIssues, type DecisionRule } from '@/utils/shared/decisionRules';
import { appLabel, useAgentEditor, useStep } from '../editor';
import { changeStep, moved, withValues } from '../stepEdits';
import type { StepData } from '../stepWords';
import FixedCheck from './FixedCheck';
import FixedMessage from './FixedMessage';
import FixedPerson from './FixedPerson';
import FixedTool from './FixedTool';
import { NEW_ENTRIES, isUnfinished, type FixedEntry, type Patch } from './fixedEntries';
import { SavedName, Toggle } from './parts';

const KINDS = ['message', 'toolCall', 'modelDecision', 'humanGate'] as const;

const entriesOf = ({ properties }: StepData): FixedEntry[] => Array.isArray(properties?.entries) ? properties.entries : [];
const withEntries = (data: StepData, edit: (entries: FixedEntry[]) => FixedEntry[]) => withValues(data, { entries: edit(entriesOf(data)) });

/** Texts and tool calls that are the same every time, one after the other. */
export default function FixedStepForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { apps, changeWithUndo } = useAgentEditor();
  const { changeData } = useStep(step);
  useHasControl('properties.entries');
  const entries = entriesOf(step.data);
  const [open, setOpen] = useState<number | undefined>(entries.length === 1 ? 0 : undefined);
  const store = (edit: (entries: FixedEntry[]) => FixedEntry[], field?: string) => changeData(data => withEntries(data, edit), field);
  const takeOut = (name: string, edit: (entries: FixedEntry[]) => FixedEntry[]) =>
    changeWithUndo(agent => changeStep(agent, step.id, data => withEntries(data, edit)), name);

  const titleOf = (entry: FixedEntry) => {
    if (entry.kind === 'message') return t(`agentEdit.fixed.message.${entry.role}`);
    if (entry.kind !== 'toolCall') return t(`agentEdit.fixed.${entry.kind}`);
    const app = apps?.find(({ name }) => name === entry.serverName);
    return [app ? appLabel(app) : entry.serverName, entry.toolName].filter(Boolean).join(' · ') || t('agentEdit.fixed.toolCall');
  };

  return (
    <Stack spacing={1.5}>
      <Typography color="textSecondary">{t('agentEdit.fixed.help')}</Typography>
      {entries.map((entry, index) => {
        const title = titleOf(entry);
        const patched = <Entry extends FixedEntry>(patch: Patch<Entry>) => (current: FixedEntry[]) => current.map((item, at) => at !== index || item.kind !== entry.kind ? item
          : { ...item, ...(typeof patch === 'function' ? patch(item as Entry) : patch) } as FixedEntry);
        const change = <Entry extends FixedEntry>(patch: Patch<Entry>) => store(patched(patch), `entry:${index}`);
        return (
          <Box key={index} sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5 }}>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Fold title={`${index + 1}. ${title}`} open={open === index} onToggle={isOpen => setOpen(isOpen ? index : undefined)}>
                <Box sx={{ pb: 2 }}>
                  {entry.kind === 'message' && <FixedMessage entry={entry} onChange={change} onRemove={(name, patch) => takeOut(name, patched(patch))} />}
                  {entry.kind === 'toolCall' && <FixedTool entry={entry} onChange={change} />}
                  {entry.kind === 'modelDecision' && <FixedCheck entry={entry} onChange={change} />}
                  {entry.kind === 'humanGate' && <FixedPerson entry={entry} onChange={change} />}
                </Box>
              </Fold>
              {open !== index && isUnfinished(entry) && <FormHelperText error>{t('agentEdit.fixed.unfinished')}</FormHelperText>}
            </Box>
            <MoreMenu label={t('agentEdit.moreFor', { name: title })} items={[
              ...(index > 0 ? [{ key: 'up', label: t('flows.human.moveUp'), onSelect: () => { setOpen(undefined); store(current => moved(current, index, index - 1)); } }] : []),
              ...(index < entries.length - 1 ? [{ key: 'down', label: t('flows.human.moveDown'), onSelect: () => { setOpen(undefined); store(current => moved(current, index, index + 1)); } }] : []),
              { key: 'remove', label: t('agentEdit.remove'), onSelect: () => { setOpen(undefined); takeOut(title, current => current.filter((_, at) => at !== index)); } },
            ]} />
          </Box>
        );
      })}
      <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: 'wrap' }}>
        {KINDS.map(kind => (
          <QuietButton changes key={kind} onClick={() => { store(current => [...current, NEW_ENTRIES[kind]]); setOpen(entries.length); }}>{t(`agentEdit.fixed.add.${kind}`)}</QuietButton>
        ))}
      </Stack>
    </Stack>
  );
}

export function FixedStepOptions({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { values, set } = useStep(step);
  useHasControl('properties.injectOnce', 'properties.outputTemplate', 'properties.rules', 'properties.decisionVariable');
  const rules = Array.isArray(values.rules) ? values.rules as DecisionRule[] : [];
  return (
    <Stack spacing={4}>
      <Group title={t('agentEdit.fixed.result')}>
        <Toggle
          label={t('agentEdit.fixed.once')}
          help={t('agentEdit.fixed.once.help')}
          checked={values.injectOnce === true}
          onChange={isOn => set({ injectOnce: isOn || undefined })}
        />
        <Field
          label={t('agentEdit.fixed.output')}
          help={t('agentEdit.fixed.output.help')}
          placeholder={'${var:name}'}
          multiline
          value={typeof values.outputTemplate === 'string' ? values.outputTemplate : ''}
          onChange={event => set({ outputTemplate: event.target.value || undefined })}
        />
      </Group>
      <Group title={t('agentEdit.fixed.rules')}>
        <CheckedField<{ rules: DecisionRule[] | undefined }>
          label={t('agentEdit.fixed.rules.label')}
          help={t('agentEdit.fixed.rules.help')}
          wrong={t('agentEdit.fixed.rules.wrong')}
          placeholder={'[{ "id": "default", "outcome": "continue" }]'}
          multiline
          minRows={3}
          mono
          shown={rules.length ? JSON.stringify(rules, null, 2) : ''}
          read={text => {
            if (!text.trim()) return { rules: undefined };
            try {
              const value: unknown = JSON.parse(text);
              return decisionRuleIssues(value, '').some(({ severity }) => severity === 'error') ? null : { rules: value as DecisionRule[] };
            } catch {
              return null;
            }
          }}
          onChange={next => set({ rules: next.rules })}
        />
        <SavedName
          label={t('agentEdit.fixed.decision')}
          help={t('agentEdit.fixed.decision.help')}
          placeholder="decision"
          value={typeof values.decisionVariable === 'string' ? values.decisionVariable : undefined}
          onChange={decisionVariable => set({ decisionVariable })}
        />
      </Group>
    </Stack>
  );
}
