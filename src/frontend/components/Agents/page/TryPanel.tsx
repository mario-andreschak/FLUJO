'use client';

import { useState } from 'react';
import { Box, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { v4 as uuid } from 'uuid';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { Flow } from '@/shared/types/flow';

const chatOf = (agent: Flow) => withWorkspaceUrl(`/chat?${new URLSearchParams({ flow: agent.id, new: uuid() })}`);

/** A chat with the agent beside its steps, so nobody leaves the page to see whether a change helped. */
export default function TryPanel({ agent, isBeside, onClose }: { agent: Flow; isBeside: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const [chat, setChat] = useState(() => chatOf(agent));
  const again = <QuietButton size="small" onClick={() => setChat(chatOf(agent))}>{t('agentEdit.try.again')}</QuietButton>;
  const frame = <Box component="iframe" key={chat} src={chat} data-flujo-avatar-panel="true" title={t('agentEdit.try.title', { name: agent.name })} sx={{ flex: 1, width: '100%', minHeight: 0, border: 0 }} />;
  if (!isBeside) {
    return (
      <Sheet open title={t('agentEdit.tryIt')} onClose={onClose}>
        <Stack sx={{ height: '100%', m: -2 }}>
          <Box sx={{ px: 2, py: 0.5 }}>{again}</Box>
          {frame}
        </Stack>
      </Sheet>
    );
  }
  return (
    <Stack
      component="aside"
      aria-label={t('agentEdit.tryIt')}
      sx={{ width: 'min(420px, 34vw)', flexShrink: 0, position: 'sticky', top: 'calc(var(--app-bar-height) + 12px)', height: 'calc(100dvh - var(--app-bar-height) - 44px)', border: 1, borderColor: 'divider', borderRadius: 1.5, overflow: 'hidden' }}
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
