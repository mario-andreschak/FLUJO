"use client";

import React, { useEffect, useState } from 'react';
import { Switch, Typography } from '@mui/material';
import { SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from '../AgentContext';

/** Holds for every agent with memory in this workspace, and says so. */
export default function ConfirmsByItself() {
  const { t } = useI18n();
  const { change } = useAgentPage();
  const [stored, setStored] = useState<boolean | null>(null);
  const { value, change: choose, flush, failure } = useSavedValue(stored ?? false, async (on: boolean) => {
    await change(() => personasService.setConfirmsByItself(on));
    setStored(on);
  });
  useEffect(() => {
    let current = true;
    personasService.confirmsByItself().then((on) => { if (current) setStored(on); }, () => undefined);
    return () => { current = false; };
  }, []);
  if (stored === null) return null;
  return (
    <SettingRow label={t('agentPage.memory.byItself')} description={t('agentPage.memory.byItselfHelp')}>
      {({ id, descriptionId }) => (
        <>
          <Switch
            checked={value}
            onChange={(_event, on) => {
              choose(on);
              flush();
            }}
            slotProps={{ input: { id, 'aria-describedby': descriptionId } }}
          />
          {failure ? <Typography role="alert" variant="body2" color="error">{t('agentPage.notSavedYet')}</Typography> : null}
        </>
      )}
    </SettingRow>
  );
}
