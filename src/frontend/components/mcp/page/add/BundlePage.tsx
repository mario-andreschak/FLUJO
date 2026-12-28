'use client';

import { useEffect, useState } from 'react';
import { LinearProgress, Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { MainButton, QuietButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { installBundle, isDiskFull, reviewBundle } from '@/frontend/services/mcp/bundles';
import type { WaitingBundle } from '@/frontend/services/mcp/waitingBundles';
import type { McpbReview } from '@/shared/types/mcp/mcpb';
import AddFailed, { DISK_FULL } from './AddFailed';
import BundleFields from './BundleFields';
import BundleReview from './BundleReview';
import { firstValues, valuesToSend, type BundleValues } from './bundleValues';
import { RequestError } from '@/frontend/utils/request';
import { type McpbErrorBody } from '@/shared/types/mcp/mcpb';

/** Adds an app from a bundle file, or brings the one that is here to the version of the file. */
export default function BundlePage({ bundle, onAdded }: { bundle: WaitingBundle; onAdded: (name: string) => Promise<void> }) {
  const { t, formatNumber } = useI18n();
  const reading = useDoing();
  const adding = useDoing();
  const [review, setReview] = useState<McpbReview>();
  const [values, setValues] = useState<BundleValues>({});
  const [wrong, setWrong] = useState<string[]>([]);

  const { file } = bundle;
  const [share, setShare] = useState<number>();
  const [attempt, setAttempt] = useState(0);
  const { run } = reading;
  useEffect(() => {
    const closed = new AbortController();
    void run(async () => {
      try {
        return await reviewBundle(bundle, { signal: closed.signal, onProgress: received => setShare(received / bundle.file.size) });
      } catch (error) {
        if (closed.signal.aborted) return undefined;
        throw isDiskFull(error) ? new Error(DISK_FULL) : error;
      }
    }, found => {
      if (!found) return;
      setReview(found);
      setValues(firstValues(found.userConfig));
    });
    return () => closed.abort();
  }, [bundle, run, attempt]);

  if (!review) {
    const isOnItsWay = share !== undefined && share < 1;
    return (
      <Stack spacing={2}>
        <Typography role="status" color="textSecondary">
          {reading.failed !== undefined ? '' : isOnItsWay
            ? t('apps.bundle.sending', { file: file.name, share: formatNumber(share, { style: 'percent', maximumFractionDigits: 0 }) })
            : t('apps.bundle.reading', { file: file.name })}
        </Typography>
        {reading.failed === undefined && (isOnItsWay
          ? <LinearProgress variant="determinate" value={share * 100} aria-label={t('apps.bundle.progress')} />
          : <LinearProgress aria-hidden />)}
        <AddFailed reason={reading.failed}>{t('apps.bundle.notRead')}</AddFailed>
        {reading.failed !== undefined && <QuietButton onClick={() => setAttempt(attempt + 1)} sx={{ alignSelf: 'flex-start' }}>{t('common.tryAgain')}</QuietButton>}
      </Stack>
    );
  }
  const canAdd = review.platformSupported && review.signature.status !== 'invalid';
  const add = () => {
    setWrong([]);
    void adding.run(async () => {
      try {
        const { serverName } = await installBundle(bundle.id, {
          reviewedDigest: review.digest, serverName: review.suggestedServerName, userConfig: valuesToSend(review.userConfig, values),
        });
        await onAdded(serverName);
      } catch (error) {
        if (error instanceof RequestError) setWrong((error.answer as Partial<McpbErrorBody> | undefined)?.fields ?? []);
        throw isDiskFull(error) ? new Error(DISK_FULL) : error;
      }
    });
  };
  return (
    <Stack component="form" noValidate spacing={2} onSubmit={event => { event.preventDefault(); add(); }}>
      <BundleReview review={review} />
      {canAdd && (
        <>
          <BundleFields
            fields={review.userConfig}
            values={values}
            wrong={wrong}
            onChange={(key, value) => setValues(before => ({ ...before, [key]: value }))}
          />
        </>
      )}
      <AddFailed reason={adding.failed} />
      {canAdd && (
        <SheetFooter><MainButton type="submit" loading={adding.isBusy}>{t(review.existing?.hasFiles ? 'common.save' : 'common.add')}</MainButton></SheetFooter>
      )}
    </Stack>
  );
}
