'use client';

import { Stack, Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { MainButton, QuietButton, SheetFooter } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { repositoryLink } from '@/utils/mcp/repositoryLink';
import AddFailed, { NEEDS_HOST_ACCESS } from './AddFailed';
import { CodeCheck } from './OfferPage';

/** Adds an app from GitHub. FLUJO downloads it, finds out how it starts and makes it ready, also without this page. */
export default function RepositoryPage({ repositoryUrl, onAdded, onIsHere }: {
  repositoryUrl: string;
  onAdded: (name: string) => Promise<void>;
  /** The person has its folder on this computer already. */
  onIsHere: () => void;
}) {
  const { t } = useI18n();
  const adding = useDoing();
  const add = async () => {
    const answer = await mcpService.installFromRepository(repositoryUrl);
    if ('error' in answer) throw new Error(answer.hostAccessRequired ? NEEDS_HOST_ACCESS : answer.error);
    await onAdded(answer.name);
  };
  return (
    <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
      <Typography sx={{ overflowWrap: 'anywhere', fontWeight: 570 }}>{repositoryUrl}</Typography>
      <Typography color="textSecondary">{t('apps.repository.about')}</Typography>
      <CodeCheck repositoryUrl={repositoryLink(repositoryUrl)?.url ?? repositoryUrl} />
      <QuietButton sx={{ ml: -1.5 }} onClick={onIsHere}>{t('apps.repository.isHere')}</QuietButton>
      <AddFailed reason={adding.failed} />
      <SheetFooter>
        <MainButton loading={adding.isBusy} onClick={() => void adding.run(add)}>{t('common.add')}</MainButton>
      </SheetFooter>
    </Stack>
  );
}
