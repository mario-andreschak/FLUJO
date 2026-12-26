"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { Box, CircularProgress, Stack, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import type { PersonaHistoryDetails, PersonaHistoryEntry } from '@/shared/types/enduringAgent';
import { useAgentPage } from './AgentContext';

function WholeText({ children }: { children: string }) {
  return (
    <Typography
      variant="body2"
      tabIndex={0}
      sx={{ color: 'text.primary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '50vh', overflow: 'auto' }}
    >
      {children}
    </Typography>
  );
}

function Part({ title, children }: { title: string; children: string }) {
  return (
    <Box sx={{ minWidth: 0 }}>
      <Typography variant="body2" sx={{ fontWeight: 570, color: 'text.primary' }}>{title}</Typography>
      <WholeText>{children}</WholeText>
    </Box>
  );
}

/** What was asked, what came of it and what the agent knew: read when somebody opens it, also years later. */
export default function HistoryDetails({ entry }: { entry: PersonaHistoryEntry }) {
  const { t } = useI18n();
  const { id } = useAgentPage();
  const [details, setDetails] = useState<PersonaHistoryDetails | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => personasService.historyDetails(id, entry.key).then((read) => {
    setDetails(read);
    setFailed(false);
  }, () => setFailed(true)), [id, entry.key]);
  useEffect(() => { void load(); }, [load, entry.outcome]);

  return (
    <Stack spacing={1}>
      <div>
        {t('agentPage.history.detail', {
          kind: t(`agentPage.kind.${entry.advanced.activityKind}`),
          origin: t(`agentPage.origin.${entry.origin}`),
        })}
      </div>
      {failed ? <Box><QuietButton onClick={() => void load()}>{t('ui.tryAgain')}</QuietButton></Box>
        : !details ? <CircularProgress size={20} aria-label={t('agentPage.loading')} /> : (
          <>
            {details.asked ? <Part title={t('agentPage.history.asked')}>{details.asked}</Part> : null}
            {details.result && !entry.memoryUpkeep && details.result !== entry.resultSummary
              ? <Part title={t('agentPage.history.answer')}>{details.result}</Part> : null}
            {details.resultGoesOnInChat ? <div>{t('agentPage.history.goesOnInChat')}</div> : null}
            {details.problem ? (
              <Part title={t('agentPage.history.problem')}>
                {details.problemKind === 'owner_account_missing' ? t('agentPage.history.ownerAccountMissing') : details.problem}
              </Part>
            ) : null}
            {details.removed ? <div>{t('agentPage.history.removed')}</div> : null}
            {details.instructions
              ? <Fold title={t('agentPage.history.instructions')}><WholeText>{details.instructions}</WholeText></Fold> : null}
          </>
        )}
    </Stack>
  );
}
