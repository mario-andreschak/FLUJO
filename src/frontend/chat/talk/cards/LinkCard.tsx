'use client';

import { useState } from 'react';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { vetElicitationUrl } from '@/shared/utils/elicitationUrl';
import { AskCard } from './Card';
import { useMatter } from './matterCards';
import styles from './Cards.module.css';

/** An app wants the person to do something on a page, mostly to sign in there. */
export function LinkCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { from, problem, answer, offers } = useMatter(matter);
  const { app, url } = matter.options as MatterOptions['form'];
  const address = vetElicitationUrl(url);
  const [wasOpened, setOpened] = useState(false);
  const no = ['decline', 'cancel'].find(offers);
  const link = address && {
    href: address.href,
    target: '_blank',
    rel: 'noopener noreferrer',
    startIcon: <OpenInNewRounded />,
    onClick: () => setOpened(true),
  };
  return (
    <AskCard
      from={from}
      title={app ? t('chat.card.appWantsPage', { app }) : t('chat.card.someAppWantsPage')}
      why={matter.text}
      problem={problem}
      buttons={(
        <>
          {link && !wasOpened && <MainButton {...link}>{t('chat.card.openPage')}</MainButton>}
          {link && wasOpened && (
            <>
              <MainButton onClick={() => answer({ action: 'done' })}>{t('chat.elicitation.urlDone')}</MainButton>
              <QuietButton {...link}>{t('chat.elicitation.urlOpenAgain')}</QuietButton>
            </>
          )}
          {no && <QuietButton onClick={() => answer({ action: no })}>{t('chat.card.notNow')}</QuietButton>}
        </>
      )}
    >
      {address ? <pre className={styles.code}>{address.href}</pre> : <p className={styles.small}>{t('chat.elicitation.urlUnsafe')}</p>}
      {address?.lookalikeHost && <p className={styles.small} role="note">{t('chat.elicitation.urlLookalike')}</p>}
      {address?.insecureLocal && <p className={styles.small}>{t('chat.elicitation.urlLocal')}</p>}
      {wasOpened && <p className={styles.small} role="status">{t('chat.elicitation.urlAfterOpen')}</p>}
    </AskCard>
  );
}
