'use client';

import { useId } from 'react';
import { FormControlLabel, MenuItem, Radio, RadioGroup, Stack, Switch, Typography } from '@mui/material';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { ChoiceCards, Field, Group } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import type { AgentToChoose } from '@/shared/utils/agentsToChoose';
import { AUTOMATION_TELLS, type AutomationTell, type OverlapStrategy } from '@/shared/types/plannedExecution';
import Condition from '../start/Condition';
import type { AutomationDraft } from './automationDraft';

const OVERLAPS: readonly OverlapStrategy[] = ['queue', 'skip', 'parallel', 'error'];
const FOR_OTHERS = ['queue', 'skip', 'error'] as const;

interface RulesPartProps {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
  flows: readonly AgentToChoose<Flow>[];
}

function Choice({ label, help, checked, onChange }: { label: string; help: string; checked: boolean; onChange: (checked: boolean) => void }) {
  const helpId = useId();
  return (
    <div>
      <FormControlLabel
        control={<Switch checked={checked} onChange={({ target }) => onChange(target.checked)} slotProps={{ input: { 'aria-describedby': helpId } }} />}
        label={label}
      />
      <Typography id={helpId} variant="body2" color="textSecondary">{help}</Typography>
    </div>
  );
}

/** What most automations never need. The defaults lose no start. */
export default function RulesPart({ draft, onChange, flows }: RulesPartProps) {
  const { t } = useI18n();
  const { condition, overlapStrategy, startRestriction, superExclusive, emergency, nonExclusiveBehavior, tell } = draft;
  const isAlone = startRestriction === 'exclusive';
  const isUsual = nonExclusiveBehavior === 'queue';
  useHasControl('aiGate', 'tell', 'overlapStrategy', 'startRestriction', 'superExclusive', 'emergency', (superExclusive || isUsual) && 'nonExclusiveBehavior');
  return (
    <Stack spacing={4}>
      <Group title={t('automations.form.fold.condition')}>
        <Condition condition={condition} onChange={next => onChange({ condition: next })} flows={flows} />
      </Group>
      <Group title={t('automations.tell.title')}>
        <RadioGroup
          aria-label={t('automations.tell.title')}
          value={tell}
          onChange={(_event, value) => onChange({ tell: value as AutomationTell })}
        >
          {AUTOMATION_TELLS.map(item => <FormControlLabel key={item} value={item} control={<Radio />} label={t(`automations.tell.${item}`)} />)}
        </RadioGroup>
        <Typography variant="body2" color="textSecondary">{t('automations.tell.help')}</Typography>
      </Group>
      <Group title={t('automations.form.fold.overlap')}>
        <ChoiceCards<OverlapStrategy>
          isLabelHidden
          label={t('automations.form.fold.overlap')}
          value={overlapStrategy}
          onChange={next => onChange({ overlapStrategy: next })}
          options={OVERLAPS.map(item => {
            const isCollecting = item === 'skip' && draft.trigger.type === 'file-watch';
            return {
              value: item,
              label: t(isCollecting ? 'automations.form.overlap.skipFiles' : `automations.form.overlap.${item}`),
              about: isCollecting ? undefined : t(`automations.form.overlap.${item}.about`),
            };
          })}
        />
      </Group>
      <Group title={t('automations.form.fold.others')}>
        <Stack spacing={1.5}>
          <Choice
            label={t('automations.form.alone')}
            help={t('automations.form.aloneHelp')}
            checked={isAlone}
            onChange={checked => onChange({ startRestriction: checked ? 'exclusive' : 'unrestricted' })}
          />
          <Choice
            label={t('automations.form.holdOthers')}
            help={t('automations.form.holdOthersHelp')}
            checked={superExclusive}
            onChange={checked => onChange({ superExclusive: checked })}
          />
          {superExclusive && (
            <Field
              select
              label={t('automations.form.others')}
              value={nonExclusiveBehavior}
              onChange={({ target }) => onChange({ nonExclusiveBehavior: target.value as AutomationDraft['nonExclusiveBehavior'] })}
            >
              {FOR_OTHERS.map(item => <MenuItem key={item} value={item}>{t(`automations.form.others.${item}`)}</MenuItem>)}
            </Field>
          )}
          <Choice
            label={t('automations.form.urgent')}
            help={t('automations.form.urgentHelp')}
            checked={emergency}
            onChange={checked => onChange({ emergency: checked })}
          />
        </Stack>
      </Group>
    </Stack>
  );
}
