'use client';

import { useState } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import { dayAndTime, sentence } from '@/frontend/utils/automationText';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { waitsWords } from '@/frontend/utils/workWords';
import { createLogger } from '@/utils/logger';
import type { RunNow } from '@/shared/types/plannedExecution';

const log = createLogger('frontend/components/automations/page/RunningRuns');

function RunningRun({ run: { since, conversationId, hasChat, waits, asks, pausedInDebugger }, at }: { run: RunNow; at: number }) {
  const i18n = useI18n();
  const { t } = i18n;
  const [stop, setStop] = useState<'asked' | 'failed'>();
  const chat = conversationId && hasChat ? magicLinkPath({ kind: 'conversation', id: conversationId }) : undefined;
  const askToStop = async (id: string) => {
    setStop('asked');
    try {
      await chatService.cancel(id);
    } catch (error) {
      log.warn('A run could not be stopped', error);
      setStop('failed');
    }
  };
  return (
    <Box component="li" sx={{ borderBottom: 1, borderColor: 'divider', pb: 0.5 }}>
      <ItemRow
        href={chat}
        primary={sentence(dayAndTime(since, at, i18n))}
        secondary={pausedInDebugger ? t('automations.state.inDebugger') : waits && waitsWords(waits, i18n)}
        state={stop !== 'asked' && asks ? <StatusLabel state="needs-you" label={t('automations.state.needsYou')} />
          : <StatusLabel state="working" label={t(stop === 'asked' ? 'chat.talk.stopping' : 'automations.state.working')} />}
      />
      {conversationId && (
        <Stack direction="row" useFlexGap sx={{ flexWrap: 'wrap', px: 0.5 }}>
          <QuietButton changes size="small" disabled={stop === 'asked'} onClick={() => void askToStop(conversationId)}>{t('chat.box.stop')}</QuietButton>
          {chat && <QuietButton size="small" href={chat}>{t('automations.run.openChat')}</QuietButton>}
        </Stack>
      )}
      {stop === 'failed' && <Typography role="alert" variant="body2" color="error" sx={{ px: 1 }}>{t('automations.run.notStopped')}</Typography>}
    </Box>
  );
}

/** The runs that go on stand above the ones that are over. */
export default function RunningRuns({ runs, at }: { runs: readonly RunNow[]; at: number }) {
  return runs.map(run => <RunningRun key={run.runId} run={run} at={at} />);
}
