'use client';

import { useState } from 'react';
import { Autocomplete } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { missingTitle, missingWords } from '@/frontend/utils/waitingWords';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard } from './Card';
import styles from './Cards.module.css';
import { useMatter } from './matterCards';

/**
 * Something was deleted that automations or agents need: another one takes its place, it comes back, or it may stay like
 * this. Or somebody may not run things any more, and automations wait for that person's rights. Or the model of an AI is
 * gone: the same AI goes on with another one.
 */
export function MissingCard({ matter }: { matter: Matter }) {
  const i18n = useI18n();
  const { t, formatList } = i18n;
  const { from, problem, answer, offers } = useMatter(matter);
  const [isChoosing, setChoosing] = useState(false);
  const isLookOnly = useIsLookOnly();
  const thing = matter.options as MatterOptions['missing'];
  const canChoose = offers('replace');
  const isAi = thing.kind === 'ai';
  const suggested = canChoose ? thing.others.find(({ id }) => id === thing.suggested) : undefined;
  const Choose = suggested ? QuietButton : MainButton;
  const BringBack = canChoose ? QuietButton : MainButton;
  const label = { app: 'chat.missing.otherApp', ai: 'chat.missing.otherAi' } as const;
  return (
    <AskCard
      from={from}
      title={missingTitle(thing.kind, matter.title, t)}
      why={missingWords(thing, i18n)}
      problem={problem}
      buttons={(
        <>
          {offers('take-over') && <MainButton onClick={() => answer({ action: 'take-over' })}>{t('automations.page.takeOver')}</MainButton>}
          {suggested && <MainButton onClick={() => answer({ action: 'replace', value: suggested.id })}>{t('chat.missing.useAi', { name: suggested.name })}</MainButton>}
          {canChoose && !isChoosing && <Choose onClick={() => setChoosing(true)}>{t(isAi ? 'chat.missing.chooseAi' : 'gone.chooseOther')}</Choose>}
          {isAi && !canChoose && !matter.machine && !isLookOnly && <MainButton href={`/models?edit=${encodeURIComponent(thing.id)}`}>{t('chat.card.openAi')}</MainButton>}
          {offers('bring-back') && <BringBack onClick={() => answer({ action: 'bring-back' })}>{t('gone.bringBack')}</BringBack>}
          {offers('let-rest') && <QuietButton onClick={() => answer({ action: 'let-rest' })}>{t('chat.missing.leaveIt')}</QuietButton>}
        </>
      )}
    >
      <p className={styles.small}>{formatList([...thing.automations, ...thing.agents])}</p>
      {offers('take-over') && !isLookOnly && <p className={styles.small}>{t('chat.missing.goOnWithMine')}</p>}
      {thing.kind === 'owner' && <p className={styles.small}>{t('automations.page.needsOwner', { place: t('settings.group.people') })}</p>}
      {canChoose && isChoosing && (
        <Autocomplete
          openOnFocus
          noOptionsText={t('ui.list.nothingFound')}
          options={thing.others}
          getOptionKey={({ id }) => id}
          getOptionLabel={({ name }) => name}
          onChange={(_event, other) => { if (other) answer({ action: 'replace', value: other.id }); }}
          renderInput={params => (
            <Field {...params} autoFocus label={t(thing.kind === 'app' || thing.kind === 'ai' ? label[thing.kind] : 'chat.missing.otherAgent')} />
          )}
        />
      )}
    </AskCard>
  );
}
