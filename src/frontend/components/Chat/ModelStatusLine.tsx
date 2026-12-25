'use client';

import { Box, CircularProgress, Typography } from '@mui/material';
import type { Translator } from '@/frontend/i18n/core';
import type { ModelStatusEvent } from '@/shared/types/execution/events';
import { A2A_UNREACHABLE_STATUS } from '@/shared/a2aModels';
import { APP_UPDATE_WAIT_STATUS } from '@/shared/types/mcp/appWait';
import { ANTIGRAVITY_RUN_WAIT_STATUS } from '@/shared/types/model/antigravitySignIn';
import { ANTIGRAVITY_RESTART_STATUS } from '@/shared/types/model/antigravityProblems';

export interface ModelStatusLineState {
  conversationId: string;
  text: string;
  /** FLUJO or the model is working; false while it waits for the person. */
  busy: boolean;
}

/** What the chat says about a run between two pieces of its answer; null clears the line. */
export function modelStatusLine(event: ModelStatusEvent, t: Translator): ModelStatusLineState | null {
  const line = (text: string, busy = true) => ({ conversationId: event.conversationId, text, busy });
  if (event.state === 'requires_action') return line(t('chat.sdk.requiresAction'), false);
  if (event.state === 'compacting') return line(t('chat.sdk.compacting'));
  if (event.kind === 'api_retry') return line(t('chat.sdk.retry', { attempt: event.attempt ?? 1 }));
  if (event.kind === 'rate_limit_event' && event.state === 'rejected') return line(t('chat.sdk.rateLimit'));
  if (event.kind === ANTIGRAVITY_RUN_WAIT_STATUS && event.state === 'waiting') return line(t('chat.sdk.antigravityWait'));
  if (event.kind === A2A_UNREACHABLE_STATUS && event.state === 'waiting') return line(t('chat.sdk.agentUnreachable'));
  if (event.kind === APP_UPDATE_WAIT_STATUS && event.state === 'waiting') return line(t('chat.sdk.appUpdating', { app: event.app ?? '' }));
  if (event.kind === ANTIGRAVITY_RESTART_STATUS && event.state === 'restarting') return line(t('chat.sdk.antigravityRestart'));
  return null;
}

export default function ModelStatusLine({ status }: { status: ModelStatusLineState }) {
  return (
    <Box role="status" aria-live="polite" sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 2, py: 1 }}>
      {status.busy && <CircularProgress size={16} aria-hidden />}
      <Typography variant="body2">{status.text}</Typography>
    </Box>
  );
}
