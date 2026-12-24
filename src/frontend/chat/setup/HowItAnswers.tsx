'use client';

import { useCallback } from 'react';
import { MenuItem, TextField } from '@mui/material';
import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import type { Answerer } from './answerers';
import { useSetupServices } from './services';
import { Loaded, useLoaded } from './useLoaded';
import { useTyping } from './useTyping';
import styles from './Setup.module.css';

type Options = NonNullable<ChatSetup['options']>;

interface Part {
  options: Options;
  /** Resolves with whether it is saved. */
  onChange: (options: Options) => Promise<boolean>;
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

/** "0,7" is a number as well as "0.7". */
const decimalOf = (text: string) => Number(text.replace(',', '.'));

/** "5.000" and "5,000" are five thousand. */
const wholeOf = (text: string) => Number(text.replace(/[.,\s](?=\d{3}(?!\d))/g, ''));

/** A number one types. It is never saved while it is out of range. */
function NumberChoice({ label, value, inputMode, read, isRight, wrong, onChange }: {
  label: string;
  value: number | undefined;
  inputMode: 'decimal' | 'numeric';
  read: (text: string) => number;
  isRight: (value: number) => boolean;
  wrong: string;
  onChange: (value: number | undefined) => Promise<boolean>;
}) {
  const { t, formatNumber } = useI18n();
  const isAllowed = (text: string) => !text.trim() || isRight(read(text));
  const typing = useTyping({
    value: value === undefined ? '' : formatNumber(value, { useGrouping: false, maximumFractionDigits: 20 }),
    isRight: isAllowed,
    onSave: async text => {
      const next = text.trim() ? read(text) : undefined;
      return next === value || onChange(next);
    },
  });
  const isWrong = !isAllowed(typing.text);
  return (
    <SettingRow label={label}>
      {({ id }) => (
        <TextField
          size="small"
          id={id}
          className={styles.select}
          value={typing.text}
          placeholder={t('chat.input.modelDefault')}
          error={isWrong || typing.isRefused}
          helperText={isWrong ? wrong : typing.isRefused ? t('chat.setup.instructionsNotSaved') : undefined}
          onChange={event => typing.type(event.target.value)}
          onBlur={typing.leave}
          slotProps={{ htmlInput: { inputMode } }}
        />
      )}
    </SettingRow>
  );
}

/** What the chosen AI really offers: at once what is saved with it, then also what its program lists. */
export function OptionsOfAi({ aiId, ...part }: Part & { aiId: string }) {
  const { t } = useI18n();
  const services = useSetupServices();
  const saved = useLoaded(services.optionsOf, aiId);
  const listed = useLoaded(services.listedOptionsOf, aiId);
  const offered = listed.value ?? saved.value;
  return (
    <>
      {offered && <OfferedOptions offered={offered} {...part} />}
      <Loaded from={listed} failed={t('chat.setup.moreNotLoaded')} />
    </>
  );
}

function OfferedOptions({ offered, options, onChange }: Part & { offered: ModelConfigurationCapabilities }) {
  const { t } = useI18n();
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
          onChange={effort => void onChange({ ...options, effort })}
        />
      )}
      {offered.priority && (
        <Choice
          label={t('chat.setup.speed')}
          help={t('chat.setup.speedHelp')}
          standard={t('chat.input.modelDefault')}
          value={options.speed}
          choices={[{ value: 'priority', name: t('chat.setup.speedFast') }]}
          onChange={speed => void onChange({ ...options, speed })}
        />
      )}
      {creativity && (
        <NumberChoice
          label={t('models.modal.creativity')}
          value={options.temperature}
          inputMode="decimal"
          read={decimalOf}
          isRight={value => value >= creativity.min && value <= creativity.max}
          wrong={t('chat.input.creativityRange', { min: creativity.min, max: creativity.max })}
          onChange={temperature => onChange({ ...options, temperature })}
        />
      )}
      {offered.maxOutputTokens && (
        <NumberChoice
          label={t('chat.setup.longestAnswer')}
          value={options.maxTokens}
          inputMode="numeric"
          read={wholeOf}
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
  return (
    <Loaded from={useLoaded(read, id)} failed={t('chat.setup.moreNotLoaded')}>
      {starts => starts.length >= (kind === 'memory' ? 1 : 2) && (
        <Choice
          label={t(kind === 'memory' ? 'chat.setup.ability' : 'chat.setup.startAt')}
          standard={t(kind === 'memory' ? 'chat.setup.everything' : 'chat.setup.fromTheStart')}
          value={starts.some(start => start.id === options.startAt) ? options.startAt : undefined}
          choices={starts.map(start => ({ value: start.id, name: start.name }))}
          onChange={startAt => void onChange({ ...options, startAt })}
        />
      )}
    </Loaded>
  );
}
