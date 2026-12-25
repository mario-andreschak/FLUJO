'use client';

import { useState } from 'react';
import { Autocomplete } from '@mui/material';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { missingWords } from '@/frontend/utils/waitingWords';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard } from './Card';
import styles from './Cards.module.css';
import { useMatter } from './matterCards';

/** Something was deleted that automations or agents need: another one takes its place, it comes back, or it may stay like this. */
export function MissingCard({ matter }: { matter: Matter }) {
  const i18n = useI18n();
  const { t, formatList } = i18n;
  const { from, problem, answer, offers } = useMatter(matter);
  const [isChoosing, setChoosing] = useState(false);
  const thing = matter.options as MatterOptions['missing'];
  const canChoose = offers('replace');
  const BringBack = canChoose ? QuietButton : MainButton;
  return (
    <AskCard
      from={from}
      title={matter.title ? t('chat.missing.deleted', { name: matter.title }) : t('chat.missing.noNameDeleted')}
      why={missingWords(thing, i18n)}
      problem={problem}
      buttons={(
        <>
          {canChoose && !isChoosing && <MainButton onClick={() => setChoosing(true)}>{t('chat.missing.chooseOther')}</MainButton>}
          {offers('bring-back') && <BringBack onClick={() => answer({ action: 'bring-back' })}>{t('chat.missing.bringBack')}</BringBack>}
          {offers('let-rest') && <QuietButton onClick={() => answer({ action: 'let-rest' })}>{t('chat.missing.leaveIt')}</QuietButton>}
        </>
      )}
    >
      <p className={styles.small}>{formatList([...thing.automations, ...thing.agents])}</p>
      {canChoose && isChoosing && (
        <Autocomplete
          autoHighlight
          openOnFocus
          noOptionsText={t('ui.list.nothingFound')}
          options={thing.others}
          getOptionKey={({ id }) => id}
          getOptionLabel={({ name }) => name}
          onChange={(_event, other) => { if (other) answer({ action: 'replace', value: other.id }); }}
          renderInput={params => (
            <Field {...params} autoFocus label={t(thing.kind === 'app' ? 'chat.missing.otherApp' : 'chat.missing.otherAgent')} />
          )}
        />
      )}
    </AskCard>
  );
}
