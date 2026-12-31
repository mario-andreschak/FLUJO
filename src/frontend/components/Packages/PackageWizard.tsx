'use client';

import { useState, type ReactNode } from 'react';
import { Box, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { MainButton, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import ChooseParts from './share/ChooseParts';
import NameAndGive from './share/NameAndGive';
import { usePackageContents } from './share/usePackageContents';
import { usePackageFile } from './share/usePackageFile';
import { usePrivateTexts } from './share/usePrivateTexts';
import WhatComesAlong from './share/WhatComesAlong';
import WhatStaysOut from './share/WhatStaysOut';

const PAGES = ['choose', 'check', 'finish'] as const;
type Page = (typeof PAGES)[number];

const TITLES: Record<Page, TranslationKey> = {
  choose: 'packages.wizard.step.select',
  check: 'packages.wizard.step.check',
  finish: 'packages.wizard.step.finish',
};

const takeFocus = (node: HTMLElement | null) => node?.focus();

/** Makes a package of agents with everything they need: what goes in, what stays here, and its name. */
export default function PackageWizard({ flowIds, onClose }: { flowIds: readonly string[]; onClose: () => void }) {
  const { t } = useI18n();
  const [page, setPage] = useState<Page>('choose');
  const contents = usePackageContents(flowIds);
  const texts = usePrivateTexts(contents.chosen, contents.imported?.secretNames, contents.found?.resolved);
  const file = usePackageFile(contents, texts);
  const { found } = contents;
  const at = PAGES.indexOf(page);

  const check = () => {
    void contents.check();
    void texts.look();
  };
  const next = () => {
    if (page === 'choose' && !found) check();
    setPage(PAGES[at + 1]);
  };

  const shown: Record<Page, () => ReactNode> = {
    choose: () => <ChooseParts contents={contents} onImported={file.takeOver} />,
    check: () => (
      <Stack spacing={3}>
        {!found && contents.failed === undefined && <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>}
        <Failed reason={contents.failed}>{t('packages.wizard.resolveFailed')}</Failed>
        {contents.failed !== undefined && <QuietButton onClick={check} sx={{ alignSelf: 'flex-start' }}>{t('ui.tryAgain')}</QuietButton>}
        {found && <WhatComesAlong found={found} parts={contents.parts.value} />}
        {found && <WhatStaysOut contents={contents} found={found} texts={texts} />}
      </Stack>
    ),
    finish: () => <NameAndGive file={file} />,
  };

  return (
    <Sheet open title={t('packages.wizard.title')} onClose={onClose}>
      <Typography variant="body2" color="textSecondary">{t('packages.install.step', { current: at + 1, total: PAGES.length })}</Typography>
      <Typography key={page} ref={takeFocus} tabIndex={-1} component="h2" variant="h3" sx={{ mb: 2, outline: 'none' }}>{t(TITLES[page])}</Typography>
      {shown[page]()}
      <Box sx={{ position: 'sticky', bottom: theme => theme.spacing(-2), zIndex: 1, display: 'flex', gap: 1, mt: 1, py: 2, bgcolor: 'background.paper' }}>
        {at > 0 && <QuietButton onClick={() => setPage(PAGES[at - 1])}>{t('ui.back')}</QuietButton>}
        {page === 'choose' && <MainButton onClick={next} disabled={contents.isEmpty}>{t('packages.wizard.next')}</MainButton>}
        {page === 'check' && found && (texts.hasLooked || texts.failed !== undefined) && <MainButton onClick={next}>{t('packages.wizard.next')}</MainButton>}
      </Box>
    </Sheet>
  );
}
