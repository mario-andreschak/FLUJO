"use client";

import React, { useState } from 'react';
import { Alert, Box, LinearProgress, Stack, Typography } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import { useWorkWords } from '@/frontend/components/NewVersion/useWorkWords';
import PathField from '@/frontend/components/shared/PathField';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { MainButton, QuietButton, Reason, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { reasonOf } from '@/frontend/utils/request';
import type { DataFolderNews, HowFolder, LookedInto } from '@/shared/types/dataFolder';
import GoBackToFolder from './GoBackToFolder';
import { lookedAt, useDataFolder } from './useDataFolder';

const USUALLY: DataFolderNews = { folder: 'C:\\Users\\somebody\\AppData\\Local\\FLUJO', isGiven: false, isWaiting: false, canOpen: true };

/** Where everything FLUJO keeps lies, and the way to another folder and back. */
export default function DataFolderSettings() {
  const { reading, act } = useDataFolder();
  return <WhenRead from={reading} usually={USUALLY}>{(news) => <Folder news={news} act={act} />}</WhenRead>;
}

type Act = ReturnType<typeof useDataFolder>['act'];

function Folder({ news, act }: { news: DataFolderNews; act: Act }) {
  const { t } = useI18n();
  const mayUseComputer = useMay('host');
  const [isMoving, setIsMoving] = useState(false);
  const [failure, setFailure] = useState<unknown>();
  const { folder, isGiven, isWaiting, before, moving, problem, canOpen } = news;
  const tryTo = (wish: Parameters<Act>[0]) => {
    setFailure(undefined);
    void act(wish).catch(setFailure);
  };

  return (
    <>
      <Typography sx={{ overflowWrap: 'anywhere', fontWeight: 570 }}>{folder}</Typography>
      {isGiven && <Typography color="textSecondary">{t('settings.setByAdministrator')}</Typography>}
      {before && <Typography color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t('dataFolder.before', { before: before.folder })}</Typography>}
      {problem && (
        <Alert severity="warning" sx={{ mt: 1, overflowWrap: 'anywhere' }}>
          <Reason says={`${t('dataFolder.notMoved', { to: problem.to })} ${t(`problem.data-folder-${problem.why}`)}`}>{(problem.why === 'failed' && problem.detail) || ''}</Reason>
        </Alert>
      )}
      {moving && (
        <Box sx={{ mt: 1.5 }}>
          <Typography role="status" sx={{ overflowWrap: 'anywhere', mb: 1 }}>{t('dataFolder.moving', moving)}</Typography>
          <LinearProgress variant="determinate" value={moving.share} aria-label={t('dataFolder.move')} />
        </Box>
      )}
      {isWaiting && <Stack sx={{ mt: 2 }}><StartAgain why={t('dataFolder.waiting')} /></Stack>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, ml: -1.5, mt: 0.5 }}>
        {canOpen && mayUseComputer && <QuietButton size="small" onClick={() => tryTo({ action: 'open' })}>{t('dataFolder.open')}</QuietButton>}
        {!isGiven && !moving && <QuietButton size="small" onClick={() => setIsMoving(true)}>{t('dataFolder.move')}</QuietButton>}
        {!moving && <GoBackToFolder news={news} act={act} />}
        {moving && <QuietButton size="small" onClick={() => tryTo({ action: 'stop' })}>{t('dataFolder.stop')}</QuietButton>}
      </Box>
      {failure !== undefined && <Typography component="div" role="alert" color="error"><Reason>{reasonOf(failure)}</Reason></Typography>}
      <Sheet open={isMoving} title={t('dataFolder.move')} onClose={() => setIsMoving(false)}>
        <ChooseFolder folder={folder} act={act} onDone={() => setIsMoving(false)} />
      </Sheet>
    </>
  );
}

function ChooseFolder({ folder, act, onDone }: { folder: string; act: Act; onDone: () => void }) {
  const { t } = useI18n();
  const work = useWorkWords(true);
  const [wanted, setWanted] = useState('');
  const [doing, setDoing] = useState<HowFolder>();
  const [failure, setFailure] = useState<unknown>();
  const isAsked = wanted.trim() !== '';
  const { value: answer } = useReading<LookedInto>(isAsked ? lookedAt(wanted) : null);
  const [lastAnswer, setLastAnswer] = useState(answer);
  useResetOnChange(answer, (next) => { if (next) setLastAnswer(next); });
  const found = isAsked ? answer ?? lastAnswer : undefined;

  const go = async (how: HowFolder) => {
    setDoing(how);
    setFailure(undefined);
    try {
      await act({ folder: wanted, how });
      onDone();
    } catch (cause) {
      setFailure(cause);
      setDoing(undefined);
    }
  };
  const button = (how: HowFolder) => ({ loading: doing === how, disabled: doing !== undefined, onClick: () => void go(how) });

  return (
    <Stack spacing={2} sx={{ pt: 1 }}>
      <PathField
        autoFocus
        label={t('dataFolder.title')}
        value={wanted}
        onChange={setWanted}
        error={found && 'problem' in found && t(`problem.data-folder-${found.problem}`)}
      />
      {found && 'place' in found && (
        <>
          <Typography sx={{ overflowWrap: 'anywhere' }}>
            {[
              t(found.holdsData ? 'dataFolder.holdsData' : 'dataFolder.goesTo', { place: found.place }),
              t('dataFolder.oldStays', { folder }),
              !found.holdsData && t('dataFolder.takeAlong.means'),
              work,
            ].filter(Boolean).join(' ')}
          </Typography>
          {found.holdsData
            ? <Box><MainButton {...button('there')}>{t('dataFolder.useThere')}</MainButton></Box>
            : (
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                <MainButton {...button('taken')}>{t('dataFolder.takeAlong')}</MainButton>
                <QuietButton {...button('empty')}>{t('dataFolder.beginEmpty')}</QuietButton>
              </Box>
            )}
        </>
      )}
      {failure !== undefined && <Typography component="div" role="alert" color="error"><Reason>{reasonOf(failure)}</Reason></Typography>}
    </Stack>
  );
}
