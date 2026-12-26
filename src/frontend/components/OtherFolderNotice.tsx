'use client';

import { Alert, Stack } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import GoBackToFolder from '@/frontend/components/Settings/GoBackToFolder';
import { useDataFolder } from '@/frontend/components/Settings/useDataFolder';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** The data lies in another folder than at the last start. Says so on every page, with the way back, until the person has read it. */
export default function OtherFolderNotice() {
  const { t } = useI18n();
  const { reading: { value: news }, act } = useDataFolder(useMay('installation'));
  if (!news?.before || news.before.isSaid) return null;
  return (
    <Alert role="note" severity="info" sx={{ borderRadius: 0, overflowWrap: 'anywhere', '& .MuiAlert-message': { overflow: 'visible' } }}>
      {t(`dataFolder.now.${news.before.how}`, { folder: news.folder, before: news.before.folder })}
      <Stack direction="row" sx={{ flexWrap: 'wrap', ml: -1.5 }}>
        <GoBackToFolder news={news} act={act} />
        <QuietButton size="small" onClick={() => void act({ action: 'known' }).catch(() => undefined)}>{t('start.left.keep')}</QuietButton>
      </Stack>
    </Alert>
  );
}
