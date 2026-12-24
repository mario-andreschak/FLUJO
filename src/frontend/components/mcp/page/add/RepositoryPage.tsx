'use client';

import { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { MainButton, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useCancelableWork } from '@/frontend/hooks/useCancelableWork';
import { prepareRepository, repositoryAddress, type RepositoryStep } from '@/frontend/services/mcp/repository';
import PlainText from '../PlainText';
import AddFailed from './AddFailed';
import type { NewApp } from './offers';
import { CodeCheck } from './OfferPage';

/** Downloads an app from GitHub, finds out how it starts, and makes it ready. */
export default function RepositoryPage({ repositoryUrl, onAdd, onMyself }: {
  repositoryUrl: string;
  onAdd: (app: NewApp, note?: string) => Promise<void>;
  /** The person enters what FLUJO could not find out. */
  onMyself: (draft: NewApp) => void;
}) {
  const { t } = useI18n();
  const work = useCancelableWork();
  const [step, setStep] = useState<RepositoryStep>();
  const [output, setOutput] = useState('');
  const [failed, setFailed] = useState<string>();
  const [draft, setDraft] = useState<NewApp>();

  const start = async () => {
    const signal = work.begin();
    setOutput('');
    setFailed(undefined);
    setDraft(undefined);
    setStep('download');
    try {
      const { config, isReady, output: words, keptAs } = await prepareRepository(repositoryUrl, {
        onStep: setStep, onOutput: chunk => setOutput(before => before + chunk), signal,
      });
      if (isReady) await onAdd(config, keptAs && t('apps.update.kept', { branch: keptAs }));
      else if (!signal.aborted) {
        setFailed(words);
        setDraft(config);
      }
    } catch (error) {
      if (!signal.aborted) setFailed(error instanceof Error ? error.message : String(error));
    }
    setStep(undefined);
  };

  return (
    <Stack spacing={2}>
      <Typography sx={{ overflowWrap: 'anywhere', fontWeight: 570 }}>{repositoryUrl}</Typography>
      <Typography color="textSecondary">{t('apps.repository.about')}</Typography>
      {!step && <CodeCheck repositoryUrl={repositoryAddress(repositoryUrl)} />}
      <Stack direction="row" useFlexGap spacing={1} aria-live="polite" sx={{ flexWrap: 'wrap', alignItems: 'center' }}>
        {step
          ? <><StatusLabel state="working" label={t(`apps.update.step.${step}`)} /><QuietButton onClick={work.cancel}>{t('apps.tool.stop')}</QuietButton></>
          : <MainButton onClick={() => void start()}>{t(failed === undefined ? 'apps.offer.download' : 'common.tryAgain')}</MainButton>}
      </Stack>
      <AddFailed reason={failed}>{t(draft ? 'apps.repository.notReady' : 'apps.repository.failed')}</AddFailed>
      {draft && <QuietButton onClick={() => onMyself(draft)} sx={{ alignSelf: 'flex-start' }}>{t('apps.repository.myself')}</QuietButton>}
      {output && <PlainText label={t('apps.output')}>{output}</PlainText>}
    </Stack>
  );
}
