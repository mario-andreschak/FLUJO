'use client';

import { useEffect, useState } from 'react';
import { Autocomplete } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';

interface App {
  name: string;
  shownName?: string;
  disabled?: boolean;
}

/** Picks one of the apps that are switched on. A chosen one stays, also when it is off or gone. */
export default function AppField({ app, onPick }: { app: string; onPick: (app: string) => void }) {
  const { t } = useI18n();
  const [apps, setApps] = useState<App[]>();
  useEffect(() => {
    let isShown = true;
    void mcpService.loadServerConfigs().then((answer: unknown) => {
      if (isShown) setApps(Array.isArray(answer) ? answer as App[] : []);
    });
    return () => { isShown = false; };
  }, []);
  const known = apps ?? [];
  return (
    <Autocomplete
      loading={!apps}
      loadingText={t('common.loading')}
      noOptionsText={t('ui.list.nothingFound')}
      options={known.filter(({ name, disabled }) => !disabled || name === app)}
      value={app ? known.find(({ name }) => name === app) ?? { name: app } : null}
      getOptionKey={({ name }) => name}
      getOptionLabel={({ name, shownName }) => shownName || name}
      isOptionEqualToValue={(option, value) => option.name === value.name}
      onChange={(_event, picked) => onPick(picked?.name ?? '')}
      renderInput={params => <Field {...params} label={t('automations.start.app')} help={apps?.length === 0 ? t('automations.start.noApps') : undefined} />}
    />
  );
}
