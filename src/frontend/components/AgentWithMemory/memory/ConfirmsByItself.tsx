"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { Switch, Typography } from '@mui/material';
import { QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSavedValue } from '@/frontend/hooks/useSavedValue';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from '../AgentContext';
import { useSaveProblem } from '../useSaveProblem';

/** Holds for every agent with memory in this workspace, and says so. */
export default function ConfirmsByItself() {
  const { t } = useI18n();
  const { id: agentId, change } = useAgentPage();
  const saveProblem = useSaveProblem();
  const [stored, setStored] = useState<boolean | null>(null);
  const [unread, setUnread] = useState(false);
  const { value, change: choose, flush, failure } = useSavedValue(`${agentId}/confirms-by-itself`, stored ?? false, async (on: boolean) => {
    await change(() => personasService.setConfirmsByItself(on));
    setStored(on);
  });
  const read = useCallback(() => personasService.confirmsByItself().then((on) => {
    setStored(on);
    setUnread(false);
  }, () => setUnread(true)), []);
  useEffect(() => { void read(); }, [read]);
  if (stored === null) {
    return unread ? (
      <Typography component="div" color="textSecondary">
        {t('agentPage.memory.byItselfUnread')}
        <QuietButton onClick={() => void read()}>{t('ui.tryAgain')}</QuietButton>
      </Typography>
    ) : null;
  }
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
          {failure ? <Typography role="alert" variant="body2" color="error">{saveProblem(failure)}</Typography> : null}
        </>
      )}
    </SettingRow>
  );
}
