'use client';

import React, { useCallback, useRef, useState } from 'react';
import { Box, Chip, Paper, Typography } from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import { workflowService } from '@/frontend/services/workflows';
import type { WorkflowRunView } from '@/shared/types/workflow';
import { WorkflowRun, workflowTokens } from './WorkflowRun';

const RUNS_SHOWN = 3;
const ACTIVE = new Set(['running', 'paused']);

interface WorkflowDockProps {
  conversationId: string;
  /** Changes when a workflow of this chat changed (a live event, a command). */
  version: number;
  /** Open a helper's conversation. */
  onOpenConversation?: (conversationId: string) => void;
  onChanged?: () => void;
  /** A run changed state, or finished and its result may have started a turn: read the chat again. */
  onProgress?: () => void;
}

/** After a run ends, keep looking a little longer: its result starts a turn in the chat. */
const LINGER_MS = 20_000;
const LINGER_REFRESH_MS = 2_500;

function RunCard({ run, ...rest }: React.ComponentProps<typeof WorkflowRun>) {
  const { t, formatNumber } = useI18n();
  const titleId = `workflow-run-${run.runId}`;
  return (
    <Paper variant="outlined" role="region" aria-labelledby={titleId} sx={{ p: 1.5, borderRadius: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <AccountTreeOutlinedIcon fontSize="small" aria-hidden />
        <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 600, flexGrow: 1 }}>
          {t('chat.workflow.title', { name: run.name })}
        </Typography>
        <Chip size="small" label={t(`chat.workflow.status.${run.status}`)} color={run.status === 'failed' ? 'error' : run.status === 'completed' ? 'success' : 'default'} />
        <Typography variant="caption" color="text.secondary">
          {t('chat.workflow.summary', { helpers: formatNumber(run.helperCount), tokens: formatNumber(workflowTokens(run)) })}
        </Typography>
      </Box>
      <WorkflowRun run={run} {...rest} />
    </Paper>
  );
}

/**
 * The chat's workflows (#1706), above the message box: each run's phases,
 * its helpers with state, time and tokens, and buttons to pause, continue or
 * stop it, stop or restart one helper, and save it as a command or an agent.
 */
export default function WorkflowDock({ conversationId, version, onOpenConversation, onChanged, onProgress }: WorkflowDockProps) {
  const { t } = useI18n();
  const [loaded, setLoaded] = useState<{ conversationId: string; runs: WorkflowRunView[] } | null>(null);
  const [lingerUntil, setLingerUntil] = useState(0);
  const request = useRef(0);
  const statuses = useRef<{ conversationId: string; byRun: Map<string, string> } | null>(null);
  const runs = loaded?.conversationId === conversationId ? loaded.runs : [];

  const load = useCallback(() => {
    const id = ++request.current;
    return workflowService.listRuns(conversationId).then((next) => {
      if (id !== request.current) return;
      setLoaded({ conversationId, runs: next });
      const before = statuses.current?.conversationId === conversationId ? statuses.current.byRun : undefined;
      const byRun = new Map(next.map((run) => [run.runId, run.status]));
      statuses.current = { conversationId, byRun };
      if (!before) return;
      const changedRuns = next.filter((run) => before.get(run.runId) !== run.status);
      if (changedRuns.length === 0) return;
      if (changedRuns.some((run) => !ACTIVE.has(run.status))) setLingerUntil(Date.now() + LINGER_MS);
      onProgress?.();
    }, () => false);
  }, [conversationId, onProgress]);

  useUpToDate(['workflows'], load, { of: `${conversationId} ${version}` });

  useInterval(() => {
    if (document.visibilityState !== 'visible') return;
    onProgress?.();
    if (Date.now() > lingerUntil) setLingerUntil(0);
  }, lingerUntil > 0 ? LINGER_REFRESH_MS : null);

  const changed = useCallback(() => {
    void load();
    onChanged?.();
  }, [load, onChanged]);

  if (runs.length === 0) return null;
  return (
    <Box role="region" aria-label={t('chat.workflow.dock')} sx={{ display: 'flex', flexDirection: 'column', gap: 1, px: { xs: 1, sm: 2 }, pb: 1 }}>
      {runs.slice(0, RUNS_SHOWN).map((run) => (
        <RunCard key={run.runId} run={run} conversationId={conversationId} onOpenConversation={onOpenConversation} onChanged={changed} />
      ))}
    </Box>
  );
}
