'use client';

import { Alert } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { reasonOfAll } from '@/frontend/utils/request';
import { nameOfApp, type AppConfig } from './appFacts';
import type { AppProblem } from './appsStore';

/** What was not saved, whichever app is open. It stays until it is saved or the person closes it. */
export default function SaveNotices({ apps, problems, onTryAgain, onForget }: {
  apps: readonly AppConfig[];
  problems: Readonly<Record<string, AppProblem>>;
  onTryAgain: () => void;
  onForget: () => void;
}) {
  const { t, formatList } = useI18n();
  const refused = apps.filter(({ name }) => problems[name]?.refused);
  const reasons = refused.map(({ name }) => problems[name]);
  return (
    <>
      {refused.length > 0 && (
        <Failed
          reason={reasonOfAll(reasons.filter(({ needsHostAccess }) => !needsHostAccess).map(({ message }) => message))}
          onClose={onForget}
          action={<QuietButton onClick={onTryAgain}>{t('common.tryAgain')}</QuietButton>}
        >
          {t('apps.notChanged', { names: formatList(refused.map(nameOfApp)) })}
          {reasons.some(({ needsHostAccess }) => needsHostAccess) && <div>{t('apps.needsHostAccess')}</div>}
        </Failed>
      )}
      {Object.values(problems).some(({ refused: isRefused }) => !isRefused) && <Alert severity="warning">{t('ui.savesLater')}</Alert>}
    </>
  );
}
