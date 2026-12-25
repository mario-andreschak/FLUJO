'use client';

import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import type { AppStatuses } from '@/shared/types/mcp/appStatus';
import { nameOfApp, runsHere, type AppConfig } from './appFacts';

/** Apps somebody here wanted to use and may not. An admin sees each once and decides. */
export default function AskedApps({ apps, statuses, onAnswer }: {
  apps: readonly AppConfig[];
  statuses: AppStatuses;
  onAnswer: (name: string, answer: AppForPeopleAnswer) => void;
}) {
  const { t } = useI18n();
  return apps.map(app => {
    const person = statuses[app.name]?.people?.askedBy;
    return person && (
      <Alert key={app.name} severity="info">
        {t('apps.people.asked', { person, app: nameOfApp(app) })}
        {' '}
        {t(runsHere(app) ? 'apps.people.openMeans' : 'apps.people.openElsewhereMeans')}
        <div>
          <QuietButton onClick={() => onAnswer(app.name, 'open')}>{t('apps.people.open')}</QuietButton>
          <QuietButton onClick={() => onAnswer(app.name, 'seen')}>{t('apps.people.notNow')}</QuietButton>
        </div>
      </Alert>
    );
  });
}
