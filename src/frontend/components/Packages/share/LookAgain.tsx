'use client';

import { useState } from 'react';
import { FormControlLabel, MenuItem, Stack, Switch } from '@mui/material';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Part } from './packageParts';
import type { PrivateTexts } from './usePrivateTexts';

/** Looks for more than what is private with certainty, by itself or with the help of an AI. */
export default function LookAgain({ texts: { options, isLooking, look, lookAlsoFor }, models }: { texts: PrivateTexts; models: Part[] }) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [modelId, setModelId] = useState('');
  return (
    <Fold title={t('packages.wizard.advancedScan')}>
      <Stack spacing={2}>
        <FormControlLabel
          control={<Switch checked={options.enableEntropy} disabled={isLookOnly || isLooking} onChange={event => lookAlsoFor({ enableEntropy: event.target.checked })} />}
          label={t('packages.wizard.entropy')}
        />
        <FormControlLabel
          control={<Switch checked={options.enableRepoSlug} disabled={isLookOnly || isLooking} onChange={event => lookAlsoFor({ enableRepoSlug: event.target.checked })} />}
          label={t('packages.wizard.repoSlug')}
        />
        {models.length > 0 && (
          <>
            <Field select label={t('packages.wizard.modelScan')} help={t('packages.wizard.modelScanHelp')} value={modelId} onChange={event => setModelId(event.target.value)}>
              {models.map(({ id, label }) => <MenuItem key={id} value={id}>{label}</MenuItem>)}
            </Field>
            {modelId && <QuietButton loading={isLooking} onClick={() => void look({ modelIdentifier: modelId })} sx={{ alignSelf: 'flex-start' }}>{t('packages.wizard.scanModel')}</QuietButton>}
          </>
        )}
      </Stack>
    </Fold>
  );
}
