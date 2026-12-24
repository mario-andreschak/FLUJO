'use client';

import { useCallback, useState } from 'react';
import { MenuItem, TextField } from '@mui/material';
import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Answerer } from './answerers';
import { useSetupServices } from './services';
import { useLoaded } from './useLoaded';
import styles from './Setup.module.css';

type Options = NonNullable<ChatSetup['options']>;

interface Part {
  options: Options;
  onChange: (options: Options) => void;
}

function Choice({ label, help, value, standard, choices, onChange }: {
  label: string;
  help?: string;
  value: string | undefined;
  standard: string;
  choices: ReadonlyArray<{ value: string; name: string }>;
  onChange: (value: string | undefined) => void;
}) {
  return (
    <SettingRow label={label} description={help}>
      {({ id, labelId }) => (
        <TextField
          select
          size="small"
          id={id}
          className={styles.select}
          value={value ?? ''}
          onChange={event => onChange(event.target.value || undefined)}
          slotProps={{ select: { labelId, displayEmpty: true } }}
        >
          <MenuItem value="">{standard}</MenuItem>
          {choices.map(choice => <MenuItem key={choice.value} value={choice.value}>{choice.name}</MenuItem>)}
        </TextField>
      )}
    </SettingRow>
  );
}

/** A number one types. It counts when the person leaves the field, and never while it is out of range. */
function NumberChoice({ label, value, isRight, wrong, onChange }: {
  label: string;
  value: number | undefined;
  isRight: (value: number) => boolean;
  wrong: string;
  onChange: (value: number | undefined) => void;
}) {
  const { t } = useI18n();
  const [typed, setTyped] = useState<string>();
  const text = typed ?? (value === undefined ? '' : String(value));
  const isWrong = text.trim() !== '' && !isRight(Number(text));
  return (
    <SettingRow label={label}>
      {({ id }) => (
        <TextField
          size="small"
          id={id}
          className={styles.select}
          value={text}
          placeholder={t('chat.input.modelDefault')}
          error={isWrong}
          helperText={isWrong ? wrong : undefined}
          onChange={event => setTyped(event.target.value)}
          onBlur={() => {
            if (isWrong || typed === undefined) return;
            setTyped(undefined);
            const next = typed.trim() === '' ? undefined : Number(typed);
            if (next !== value) onChange(next);
          }}
          slotProps={{ htmlInput: { inputMode: 'decimal' } }}
        />
      )}
    </SettingRow>
  );
}

/** Only what the chosen AI really offers. */
export function OptionsOfAi({ aiId, options, onChange }: Part & { aiId: string }) {
  const { t } = useI18n();
  const services = useSetupServices();
  const offered = useLoaded(services.optionsOf, aiId).value;
  if (!offered) return null;
  const efforts = offered.effortLevels ?? offered.thinkingLevels;
  const { creativity } = offered;
  return (
    <>
      {efforts && (
        <Choice
          label={t('chat.setup.effort')}
          help={t('chat.setup.effortHelp')}
          standard={t('chat.input.modelDefault')}
          value={options.effort}
          choices={efforts.map(level => ({
            value: level,
            name: level in MODEL_LEVEL_LABELS ? t(MODEL_LEVEL_LABELS[level]) : level,
          }))}
          onChange={effort => onChange({ ...options, effort })}
        />
      )}
      {offered.priority && (
        <Choice
          label={t('chat.setup.speed')}
          help={t('chat.setup.speedHelp')}
          standard={t('chat.input.modelDefault')}
          value={options.speed}
          choices={[{ value: 'priority', name: t('chat.setup.speedFast') }]}
          onChange={speed => onChange({ ...options, speed })}
        />
      )}
      {creativity && (
        <NumberChoice
          label={t('models.modal.creativity')}
          value={options.temperature}
          isRight={value => value >= creativity.min && value <= creativity.max}
          wrong={t('chat.input.creativityRange', { min: creativity.min, max: creativity.max })}
          onChange={temperature => onChange({ ...options, temperature })}
        />
      )}
      {offered.maxOutputTokens && (
        <NumberChoice
          label={t('chat.setup.longestAnswer')}
          value={options.maxTokens}
          isRight={value => Number.isInteger(value) && value > 0}
          wrong={t('chat.input.maxTokensWhole')}
          onChange={maxTokens => onChange({ ...options, maxTokens })}
        />
      )}
    </>
  );
}

/** The step an agent starts at, or the ability an agent with memory uses. */
export function StartOf({ answerer: { kind, id, name }, options, onChange }: Part & { answerer: Answerer }) {
  const { t } = useI18n();
  const { startsOf } = useSetupServices();
  const read = useCallback(() => startsOf({ kind, id, name }), [startsOf, kind, id, name]);
  const starts = useLoaded(read, id).value;
  if (!starts || starts.length < (kind === 'memory' ? 1 : 2)) return null;
  return (
    <Choice
      label={t(kind === 'memory' ? 'chat.setup.ability' : 'chat.setup.startAt')}
      standard={t(kind === 'memory' ? 'chat.setup.everything' : 'chat.setup.fromTheStart')}
      value={starts.some(start => start.id === options.startAt) ? options.startAt : undefined}
      choices={starts.map(start => ({ value: start.id, name: start.name }))}
      onChange={startAt => onChange({ ...options, startAt })}
    />
  );
}
