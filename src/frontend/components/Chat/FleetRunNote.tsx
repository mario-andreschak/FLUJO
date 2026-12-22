'use client';

import React, { useState } from 'react';
import { Box, Button, Typography } from '@mui/material';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import OpenInNewRounded from '@mui/icons-material/OpenInNewRounded';
import type { FleetProblem } from '@/shared/types/fleet';
import { FLEET_CALLER_TOOLS_SINCE, type FleetRunInfo, type FleetRunNotice } from '@/shared/fleetModels';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FleetProblemAlert from '@/frontend/components/Fleet/FleetProblemAlert';
import { chatPath, defaultOpenWindow, openMachine, reserveWindow } from '@/frontend/components/Fleet/openMachine';
import { useFleetAction } from '@/frontend/components/Fleet/useFleetAction';

const NOTICE_KEYS: Record<FleetRunNotice, TranslationKey> = {
  'older-machine': 'chat.fleet.olderMachine',
  'quick-chat-off': 'chat.fleet.quickChatOff',
  'no-tools-connection': 'chat.fleet.noToolsConnection',
  'awaiting-approval': 'chat.fleet.awaitingApproval',
  stopped: 'chat.fleet.stopped',
  paused: 'chat.fleet.paused',
  'cut-off': 'chat.fleet.cutOff',
};

/** Notices that describe the machine, not this answer: the chat says them once. */
export const FLEET_NOTICES_SAID_ONCE: ReadonlySet<FleetRunNotice> = new Set(['older-machine', 'quick-chat-off', 'no-tools-connection']);

export interface FleetRunNoteProps {
  run: FleetRunInfo;
  /** False when an earlier answer of this chat already said the same notice. */
  showNotice: boolean;
}

/**
 * Under an answer of a Fleet model (#1954): which machine ran it, why it ran without its tools when it did, and a
 * button that opens the conversation on that machine (with the tool steps it took there).
 */
export default function FleetRunNote({ run, showNotice }: FleetRunNoteProps) {
  const { t } = useI18n();
  const actions = useFleetAction();
  const [problem, setProblem] = useState<FleetProblem | null>(null);
  const openKey = `fleet-chat:${run.machineId}:${run.conversationId ?? ''}`;
  const notice = run.notice && showNotice ? NOTICE_KEYS[run.notice] : undefined;

  const open = async () => {
    if (!run.conversationId) return;
    setProblem(null);
    const failed = await openMachine(actions, openKey, run.machineId, reserveWindow(), defaultOpenWindow, chatPath(run.conversationId));
    if (failed) setProblem(failed);
  };

  return (
    <Box sx={{ mt: 0.5, maxWidth: '75vw' }} data-testid="fleet-run-note">
      {notice && (
        <Typography role="note" variant="caption" color="text.secondary" sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
          <InfoOutlinedIcon fontSize="inherit" aria-hidden />
          {t(notice, { machine: run.machineName, version: FLEET_CALLER_TOOLS_SINCE })}
        </Typography>
      )}
      {run.conversationId && (
        <Button
          size="small"
          variant="text"
          onClick={() => void open()}
          disabled={actions.isPending(openKey)}
          startIcon={<OpenInNewRounded fontSize="small" />}
          sx={{ px: 0.5, minWidth: 0, textTransform: 'none' }}
        >
          {t('chat.fleet.openOnMachine', { machine: run.machineName })}
        </Button>
      )}
      {problem && <FleetProblemAlert problem={problem} dense />}
    </Box>
  );
}
