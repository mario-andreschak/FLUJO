'use client';

import { useCallback, useEffect, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { installMcpbFile, McpbRequestError, reviewMcpbFile } from '@/frontend/services/mcp/bundles';
import type { McpbReview } from '@/shared/types/mcp/mcpb';
import AddFailed from './AddFailed';
import BundleFields from './BundleFields';
import BundleReview from './BundleReview';
import { firstValues, valuesToSend, type BundleValues } from './bundleFields';

/** Adds an app from a bundle file, or brings the one that is here to the version of the file. */
export default function BundlePage({ file, onAdded }: { file: File; onAdded: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const reading = useDoing();
  const adding = useDoing();
  const [review, setReview] = useState<McpbReview>();
  const [values, setValues] = useState<BundleValues>({});
  const [wrong, setWrong] = useState<string[]>([]);

  const { run } = reading;
  const read = useCallback(() => run(() => reviewMcpbFile(file, ''), found => {
    setReview(found);
    setValues(firstValues(found.userConfig));
  }), [file, run]);
  useEffect(() => { void read(); }, [read]);

  if (!review) {
    return (
      <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Typography role="status" color="textSecondary">{reading.failed === undefined ? t('apps.bundle.reading', { file: file.name }) : ''}</Typography>
        <Failed reason={reading.failed}>{t('apps.bundle.notRead')}</Failed>
        {reading.failed !== undefined && <QuietButton onClick={() => void read()}>{t('common.tryAgain')}</QuietButton>}
      </Stack>
    );
  }
  const canAdd = review.platformSupported && review.signature.status !== 'invalid';
  const add = () => {
    setWrong([]);
    void adding.run(async () => {
      try {
        const { serverName } = await installMcpbFile(file, {
          reviewedDigest: review.digest, serverName: review.suggestedServerName, userConfig: valuesToSend(review.userConfig, values),
        }, '');
        await onAdded(serverName);
      } catch (error) {
        if (error instanceof McpbRequestError) setWrong(error.fields);
        throw error;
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
          <MainButton type="submit" loading={adding.isBusy} sx={{ alignSelf: 'flex-start' }}>{t(review.existing ? 'apps.update.now' : 'apps.offer.add')}</MainButton>
        </>
      )}
      <AddFailed reason={adding.failed} />
    </Stack>
  );
}
