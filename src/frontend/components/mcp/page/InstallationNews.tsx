'use client';

import { useEffect, useState } from 'react';
import { Alert, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { mcpService } from '@/frontend/services/mcp';
import { isInstalling, type AppInstallation } from '@/shared/types/mcp/appInstallation';
import Part from './Part';
import PlainText from './PlainText';

const LOOK_EVERY_MS = 1000;

/** What the programs wrote, as long as somebody looks at it. */
function Output({ name, id, goesOn }: { name: string; id: string; goesOn: boolean }) {
  const { t } = useI18n();
  const [written, setWritten] = useState({ id, text: '', next: 0 });
  const from = written.id === id ? written.next : 0;
  const [looks, setLooks] = useState(0);
  useInterval(() => setLooks(count => count + 1), goesOn ? LOOK_EVERY_MS : null);
  useEffect(() => {
    let isGone = false;
    void mcpService.readInstallationLog(name, from).then(news => {
      if (isGone || !news?.text) return;
      setWritten(before => ({ id, text: (before.id === id ? before.text : '') + news.text, next: news.next }));
    });
    return () => { isGone = true; };
  }, [name, id, from, goesOn, looks]);
  return <PlainText label={t('apps.output')}>{written.id === id ? written.text : ''}</PlainText>;
}

/** What a person can do while the app is updated or installed, and how it ended. It is the same in every window. */
export default function InstallationNews({ name, installation, onInstall, onWaitNoLonger, onChooseFile, onEnd }: {
  name: string;
  installation: AppInstallation | undefined;
  onInstall: () => void;
  onWaitNoLonger: (kind: AppInstallation['kind']) => void;
  /** For an app from a bundle file that is not here any more. */
  onChooseFile: () => void;
  /** Stops it, or puts away what it says. */
  onEnd: () => void;
}) {
  const { t } = useI18n();
  if (!installation) return null;
  const { id, kind, state, error, isGone, missingFolder, keptAs, needsInstall, needsFile } = installation;
  const goesOn = isInstalling(installation);
  if (!goesOn && state === 'stopped' && !needsInstall) return null;
  if (needsFile) return (
    <Stack component="section" aria-label={t('apps.install')} spacing={1}>
      <Typography>{t('apps.bundle.needsFile')}</Typography>
      <MainButton onClick={onChooseFile} sx={{ alignSelf: 'flex-start' }}>{t('apps.import')}</MainButton>
    </Stack>
  );
  return (
    <Stack component="section" aria-label={t('apps.install')} spacing={1}>
      {goesOn && installation.isInUse && <Typography>{t('apps.update.inUse')}</Typography>}
      {goesOn && installation.step !== 'start' && (
        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1, ml: -1.5 }}>
          {installation.isInUse && <QuietButton changes onClick={() => onWaitNoLonger(kind)}>{t('apps.update.waitNoLonger')}</QuietButton>}
          <QuietButton onClick={onEnd}>{t('apps.tool.stop')}</QuietButton>
        </Stack>
      )}
      {!goesOn && (
        <Failed reason={state !== 'failed' ? undefined : missingFolder || isGone ? '' : error ?? ''} onClose={needsInstall ? undefined : onEnd}>
          {missingFolder ? t('apps.install.noFolder', { folder: missingFolder })
            : isGone ? `${t('apps.install.gone')}.`
            : t(kind === 'update' && !needsInstall ? 'apps.update.oldBack' : 'apps.install.failed')}
        </Failed>
      )}
      {needsInstall && !goesOn && <MainButton onClick={onInstall} sx={{ alignSelf: 'flex-start' }}>{t(state === 'failed' ? 'ui.tryAgain' : 'apps.installNow')}</MainButton>}
      {keptAs && !goesOn && <Alert severity="info" onClose={needsInstall ? undefined : onEnd}>{t('apps.update.kept', { branch: keptAs })}</Alert>}
      {id && <Part title={t('apps.output')}><Output name={name} id={id} goesOn={goesOn} /></Part>}
    </Stack>
  );
}
