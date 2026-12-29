'use client';

import { Switch, Typography } from '@mui/material';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppForPeople } from '@/shared/types/mcp/appUse';
import { runsHere, type AppConfig } from './appFacts';

/** Who may use an app that runs as a program, while several people use this FLUJO. */
export default function AppPeople({ app, people, onOpen }: {
  app: AppConfig;
  people: AppForPeople;
  /** An admin opens the app for everybody here, or takes that back. */
  onOpen: (isOpen: boolean) => void;
}) {
  const { t } = useI18n();
  if (people.mayOpen && people.use) {
    return (
      <SettingRow label={t('apps.people.open')} description={t(runsHere(app) ? 'apps.people.openMeans' : 'apps.people.openElsewhereMeans')}>
        {({ id, descriptionId }) => (
          <Switch
            checked={people.isOpen === true}
            onChange={event => onOpen(event.target.checked)}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
        )}
      </SettingRow>
    );
  }
  const text = people.isForTheTeam ? 'apps.people.team'
    : people.use === 'nothing' ? 'problem.APP_NEEDS_RIGHT'
      : people.use === 'own-files' ? 'apps.people.ownFiles'
        : people.isOpen && 'apps.people.isOpen';
  return text ? <Typography variant="body2" color="textSecondary">{t(text)}</Typography> : null;
}
