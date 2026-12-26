'use client';

import { useState } from 'react';
import { Alert, Box } from '@mui/material';
import CopyBlock from '@/frontend/components/shared/CopyBlock';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StorageStatus } from '@/shared/types/waitingSave';

const DOCKER_GUIDE = 'https://github.com/mario-andreschak/FLUJO/blob/main/docs/start-here/docker.md#keep-what-is-in-an-older-container';
const SEEN = 'flujo-lost-with-container-seen';

const NOTICE = { borderRadius: 0, '& .MuiAlert-message': { overflow: 'visible' } };

const portLines = (port: string) => `    ports:
      - "127.0.0.1:${port}:4200"
      - "127.0.0.1:4201:4201"
    environment:
      FLUJO_PORT_ON_THIS_COMPUTER: "127.0.0.1:${port}"`;

function readSeen(): string | null {
  try { return window.localStorage.getItem(SEEN); } catch { return null; }
}

/** What docker-compose.yml is missing: a place for everything FLUJO keeps, and that only this computer reaches its port. */
export default function DockerNotice({ lostWithContainer: lost, isComputerUnknown }: Pick<StorageStatus, 'lostWithContainer' | 'isComputerUnknown'>) {
  const { t } = useI18n();
  const [seen, setSeen] = useState(readSeen);
  const [areLinesShown, setAreLinesShown] = useState(false);
  const close = () => {
    setSeen(lost ?? null);
    try { if (lost) window.localStorage.setItem(SEEN, lost); } catch { /* Then it is said again next time. */ }
  };
  return (
    <>
      {isComputerUnknown && (
        <Alert severity="warning" sx={NOTICE} data-testid="docker-computer-unknown">
          {t('docker.computerUnknown')}
          {areLinesShown && <CopyBlock text={portLines(window.location.port || '4200')} />}
          <Box sx={{ ml: -1.5 }}>
            {!areLinesShown && <QuietButton size="small" onClick={() => setAreLinesShown(true)}>{t('docker.showLines')}</QuietButton>}
            <QuietButton size="small" href="/settings?section=users">{t('docker.signIn')}</QuietButton>
          </Box>
        </Alert>
      )}
      {lost && lost !== seen && (
        <Alert severity="warning" sx={NOTICE} onClose={close} closeText={t('common.close')} data-testid="docker-lost">
          {t(`docker.lost.${lost}`)}
          <Box sx={{ ml: -1.5 }}><QuietButton size="small" href={DOCKER_GUIDE} target="_blank" rel="noreferrer">{t('docker.howToKeep')}</QuietButton></Box>
        </Alert>
      )}
    </>
  );
}
