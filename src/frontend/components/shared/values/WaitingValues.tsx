'use client';

import { useState } from 'react';
import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { answerWaitingValue, loadWaitingValues } from '@/frontend/services/sharedValues';
import type { ValuePlace, WaitingValue } from '@/shared/types/valuePlaces';

const READS_APART_MS = 2_000;

/** Shared values somebody wants to send to a new place. Whoever may see stored keys says yes or no, once. */
export default function WaitingValues({ of, showsRefused = false }: {
  /** Only values on their way to these. */
  of?: readonly ValuePlace['kind'][];
  /** Also what got a no, to change that answer. */
  showsRefused?: boolean;
}) {
  const { t } = useI18n();
  const [waiting, setWaiting] = useState<WaitingValue[]>([]);
  const [failed, setFailed] = useState<string>();
  const read = async () => setWaiting(await loadWaitingValues());
  useUpToDate(['values'], read, { apartMs: READS_APART_MS });
  const answer = async (place: WaitingValue, mayGo: boolean) => {
    setFailed(undefined);
    try {
      await answerWaitingValue(place, mayGo);
      await read();
    } catch (error) {
      setFailed(error instanceof Error ? error.message : String(error));
    }
  };
  const shown = waiting.filter(({ kind, isRefused }) => (showsRefused || !isRefused) && (!of || of.includes(kind)));
  if (shown.length === 0) return null;
  return (
    <Box sx={{ display: 'grid', gap: 1, mb: 2 }}>
      {shown.map(place => {
        const { kind, value, name, address, askedBy, isRefused } = place;
        const says = isRefused ? 'values.place.refused' : askedBy ? 'values.place.asks' : 'values.place.asksUnknown';
        return (
          <Alert key={`${kind}:${value}:${address}`} severity="info" sx={{ overflowWrap: 'anywhere' }}>
            {t(says, { person: askedBy ?? '', value, name, address })}
            <div>
              <QuietButton onClick={() => void answer(place, true)}>{t(isRefused ? 'values.place.yesAfterAll' : 'values.place.yes')}</QuietButton>
              {!isRefused && <QuietButton onClick={() => void answer(place, false)}>{t('values.place.no')}</QuietButton>}
            </div>
          </Alert>
        );
      })}
      {failed && <Alert severity="error">{t('values.place.failed')}<details><summary>{t('chat.page.errorDetails')}</summary>{failed}</details></Alert>}
    </Box>
  );
}
