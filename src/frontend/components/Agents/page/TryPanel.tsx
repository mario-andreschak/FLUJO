'use client';

import { useEffect } from 'react';
import { Box, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { tryAddress } from '@/frontend/utils/chatAddresses';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Flow } from '@/shared/types/flow';
import type { Trying } from './useTry';

/** A chat with the agent beside its steps, so nobody leaves the page to see whether a change helped. */
export default function TryPanel({ agent, trying: { number, part, frame: frameRef, begin }, isBeside, onClose }: { agent: Flow; trying: Trying; isBeside: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const closeOnEscape = (page: Window | null) => page?.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) onClose();
  });
  const again = <QuietButton size="small" onClick={() => begin()}>{t('agentEdit.try.again')}</QuietButton>;
  const frame = <Box component="iframe" key={number} ref={frameRef} src={withWorkspaceUrl(tryAddress(agent.id, part))} data-flujo-avatar-panel="true" data-tried-agent={agent.id} title={t('agentEdit.try.title', { name: agent.name })} onLoad={event => closeOnEscape(event.currentTarget.contentWindow)} sx={{ flex: 1, width: '100%', minHeight: 0, border: 0 }} />;
  useEffect(() => {
    const before = document.activeElement;
    return () => { if (before instanceof HTMLElement && document.activeElement === document.body) before.focus(); };
  }, []);
  if (!isBeside) {
    return (
      <Sheet open isFilled title={t('agentEdit.tryIt')} action={again} onClose={onClose}>
        <Stack sx={{ height: '100%' }}>{frame}</Stack>
      </Sheet>
    );
  }
  return (
    <Stack
      component="aside"
      aria-label={t('agentEdit.tryIt')}
      sx={{ width: 'min(420px, 34vw)', flexShrink: 0, position: 'sticky', top: 'calc(var(--page-top) + 12px)', height: 'calc(var(--page-height) - 44px)', border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', px: 2, py: 1, borderBottom: 1, borderColor: 'divider' }}>
        <Typography component="h2" variant="subtitle1" sx={{ flex: 1, minWidth: 0 }}>{t('agentEdit.tryIt')}</Typography>
        {again}
        <Tooltip title={t('ui.close')}><IconButton size="small" aria-label={t('ui.close')} onClick={onClose}><CloseRounded fontSize="small" /></IconButton></Tooltip>
      </Stack>
      {frame}
    </Stack>
  );
}
