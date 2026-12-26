'use client';

import { useId } from 'react';
import { FormControlLabel, MenuItem, Radio, RadioGroup, Stack, Switch, Typography } from '@mui/material';
import { LevelChooser } from '@/frontend/chat/setup/LevelChooser';
import { Field, Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';
import { AUTOMATION_TELLS, type AutomationTell, type OverlapStrategy } from '@/shared/types/plannedExecution';
import Condition from '../start/Condition';
import type { AutomationDraft } from './automationDraft';

const OVERLAPS: readonly OverlapStrategy[] = ['queue', 'skip', 'parallel', 'error'];
/** The same three choices as in a chat. One that ends when it would have to ask has none of them. */
const LEVELS = { auto: 'never', matters: 'matters', pause: 'ask', fail: undefined } as const;
const POLICIES = { never: 'auto', matters: 'matters', ask: 'pause' } as const;
const FOR_OTHERS = ['queue', 'skip', 'error'] as const;

interface RulesPartProps {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
  flows: readonly Flow[];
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
  const { condition, overlapStrategy, startRestriction, superExclusive, emergency, nonExclusiveBehavior, tell, approvalPolicy } = draft;
  const isAlone = startRestriction === 'exclusive';
  return (
    <Stack spacing={0.5}>
      <Fold title={t('automations.form.fold.condition')} defaultOpen={condition !== null}>
        <Condition condition={condition} onChange={next => onChange({ condition: next })} flows={flows} />
      </Fold>
      <Fold title={t('chat.box.level')} defaultOpen={approvalPolicy !== 'auto'}>
        {approvalPolicy === 'fail' && <Typography variant="body2" sx={{ mb: 1 }}>{t('automations.form.endsWhenAsking')}</Typography>}
        <LevelChooser level={LEVELS[approvalPolicy]} onChange={level => onChange({ approvalPolicy: POLICIES[level] })} />
      </Fold>
      <Fold title={t('automations.tell.title')} defaultOpen={tell !== 'always'}>
        <RadioGroup
          aria-label={t('automations.tell.title')}
          value={tell}
          onChange={(_event, value) => onChange({ tell: value as AutomationTell })}
        >
          {AUTOMATION_TELLS.map(item => <FormControlLabel key={item} value={item} control={<Radio />} label={t(`automations.tell.${item}`)} />)}
        </RadioGroup>
        <Typography variant="body2" color="textSecondary">{t('automations.tell.help')}</Typography>
      </Fold>
      <Fold title={t('automations.form.fold.overlap')} defaultOpen={overlapStrategy !== 'queue'}>
        <RadioGroup
          aria-label={t('automations.form.fold.overlap')}
          value={overlapStrategy}
          onChange={(_event, value) => onChange({ overlapStrategy: value as OverlapStrategy })}
        >
          {OVERLAPS.map(item => <FormControlLabel key={item} value={item} control={<Radio />} label={t(`automations.form.overlap.${item}`)} />)}
        </RadioGroup>
      </Fold>
      <Fold title={t('automations.form.fold.others')} defaultOpen={isAlone || superExclusive || emergency}>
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
      </Fold>
    </Stack>
  );
}
