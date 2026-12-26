'use client';

import { MODEL_LEVEL_LABELS } from '@/frontend/components/models/levelLabels';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { ModelConfigurationCapabilities } from '@/shared/types/model/provider';
import { kindName } from '@/frontend/components/Agents/steps/stepWords';
import type { Answerer } from './answerers';
import { Choice, NumberChoice, wholeOf } from './Choice';
import { useSetupServices } from './services';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';

type Options = NonNullable<ChatSetup['options']>;

interface Part {
  options: Options;
  /** Resolves with whether it is saved. */
  onChange: (options: Options) => Promise<boolean>;
}

/** "0,7" is a number as well as "0.7". */
const decimalOf = (text: string) => Number(text.replace(',', '.'));

/** What the chosen AI really offers: at once what is saved with it, then also what its program lists. */
export function OptionsOfAi({ aiId, ...part }: Part & { aiId: string }) {
  const { t } = useI18n();
  const services = useSetupServices();
  const saved = useReading(aiId, services.optionsOf);
  const listed = useReading(aiId, services.listedOptionsOf);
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
          standard={t('chat.input.modelDefault')}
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
          standard={t('chat.input.modelDefault')}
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
  const starts = useReading(`${kind} ${id}`, () => startsOf({ kind, id, name }));
  return (
    <Loaded from={starts} failed={t('chat.setup.moreNotLoaded')}>
      {places => places.length >= (kind === 'memory' ? 1 : 2) && (
        <Choice
          label={t(kind === 'memory' ? 'chat.setup.ability' : 'chat.setup.startAt')}
          standard={t(kind === 'memory' ? 'chat.setup.everything' : 'chat.setup.fromTheStart')}
          value={places.some(place => place.id === options.startAt) ? options.startAt : undefined}
          choices={places.map(place => ({ value: place.id, name: place.name || kindName(place.kind ?? '', t) }))}
          onChange={startAt => void onChange({ ...options, startAt })}
        />
      )}
    </Loaded>
  );
}
