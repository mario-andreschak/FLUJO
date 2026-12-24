'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, Chip, IconButton, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { useInterval } from '@/frontend/hooks/timing';
import { workflowService, type WorkflowAction } from '@/frontend/services/workflows';
import type { WorkflowHelperView, WorkflowRunView } from '@/shared/types/workflow';

/** How often an active workflow is read again while the chat is on screen. */
const ACTIVE_REFRESH_MS = 2_500;
/** Above these, the card notes that the workflow is large (just a note). */
export const LARGE_WORKFLOW_HELPERS = 25;
export const LARGE_WORKFLOW_TOKENS = 1_500_000;
const RUNS_SHOWN = 3;
const ACTIVE = new Set(['running', 'paused', 'waiting_for_go_ahead']);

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

/** A running helper's time so far is measured to the run's last change, which moves on every poll. */
function seconds(helper: WorkflowHelperView, now: number): number {
  if (!helper.startedAt) return 0;
  return Math.max(0, Math.round(((helper.endedAt ?? now) - helper.startedAt) / 1000));
}

export function isLargeWorkflow(run: Pick<WorkflowRunView, 'helperCount' | 'usage'>): boolean {
  return run.helperCount > LARGE_WORKFLOW_HELPERS || run.usage.inputTokens + run.usage.outputTokens > LARGE_WORKFLOW_TOKENS;
}

/** Group helpers by phase, in the order of meta's phases and then the order phases were entered. */
export function helpersByPhase(run: WorkflowRunView): Array<{ phase: string; helpers: WorkflowHelperView[] }> {
  const order = [...run.phases.map((phase) => phase.title), ...run.enteredPhases];
  const groups = new Map<string, WorkflowHelperView[]>();
  for (const title of order) if (!groups.has(title)) groups.set(title, []);
  for (const helper of [...run.helpers].sort((a, b) => a.position - b.position)) {
    const key = helper.phase ?? '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(helper);
  }
  return [...groups.entries()].filter(([, helpers], index) => helpers.length > 0 || index < run.phases.length)
    .map(([phase, helpers]) => ({ phase, helpers }));
}

function RunCard({ run, conversationId, onOpenConversation, onChanged }: {
  run: WorkflowRunView;
  conversationId: string;
  onOpenConversation?: (id: string) => void;
  onChanged: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [commandName, setCommandName] = useState<string | null>(null);
  const [script, setScript] = useState<string | null>(null);
  const now = run.finishedAt ?? run.updatedAt;
  const active = ACTIVE.has(run.status);
  const tokens = run.usage.inputTokens + run.usage.outputTokens;
  const titleId = `workflow-run-${run.runId}`;

  const act = async (work: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
      if (success) setNotice({ tone: 'success', text: success });
      onChanged();
    } catch (error) {
      setNotice({ tone: 'error', text: t('chat.workflow.failed', { error: error instanceof Error ? error.message : String(error) }) });
    } finally {
      setBusy(false);
    }
  };
  const runAction = (action: WorkflowAction, position?: number) => act(() => workflowService.act(conversationId, run.runId, action, position));

  return (
    <Paper variant="outlined" role="region" aria-labelledby={titleId} sx={{ p: 1.5, borderRadius: 2 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <AccountTreeOutlinedIcon fontSize="small" aria-hidden />
        <Typography id={titleId} variant="subtitle2" sx={{ fontWeight: 600, flexGrow: 1 }}>
          {t('chat.workflow.title', { name: run.name })}
        </Typography>
        <Chip size="small" label={t(`chat.workflow.status.${run.status}`)} color={run.status === 'failed' ? 'error' : run.status === 'completed' ? 'success' : 'default'} />
        <Typography variant="caption" color="text.secondary">
          {t('chat.workflow.summary', { helpers: formatNumber(run.helperCount), tokens: formatNumber(tokens) })}
        </Typography>
      </Box>
      {run.saveProblem && <Alert severity="warning" sx={{ mt: 1 }}>{t(`storage.notSaved.${run.saveProblem}`)}</Alert>}
      {run.pauseReason && run.status !== 'running' && (
        <Typography variant="body2" sx={{ mt: 0.5 }}>{run.pauseReason}</Typography>
      )}
      {isLargeWorkflow(run) && (
        <Typography variant="caption" color="warning.main" component="p" sx={{ mt: 0.5 }}>{t('chat.workflow.large')}</Typography>
      )}
      {run.error && <Typography variant="body2" color="error" sx={{ mt: 0.5 }}>{run.error}</Typography>}

      <Box sx={{ mt: 1 }}>
        {helpersByPhase(run).map(({ phase, helpers }) => (
          <Box key={phase || 'none'} sx={{ mb: 0.5 }}>
            <Typography variant="caption" sx={{ fontWeight: 600 }}>{phase || t('chat.workflow.noPhase')}</Typography>
            <Box component="ul" aria-label={t('chat.workflow.helpersIn', { phase: phase || t('chat.workflow.noPhase') })} sx={{ listStyle: 'none', pl: 1, my: 0 }}>
              {helpers.map((helper) => {
                const label = helper.label ?? t('chat.workflow.helper', { number: helper.position + 1 });
                return (
                  <Box component="li" key={helper.position} sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                    {helper.childConversationId && onOpenConversation
                      ? <Button size="small" sx={{ textTransform: 'none', p: 0, minWidth: 0 }} onClick={() => onOpenConversation(helper.childConversationId!)}>{label}</Button>
                      : <Typography variant="body2">{label}</Typography>}
                    <Typography variant="caption" color="text.secondary">
                      {t('chat.workflow.helperLine', {
                        state: t(`chat.workflow.helperState.${helper.state}`),
                        seconds: formatNumber(seconds(helper, now)),
                        tokens: formatNumber((helper.usage?.inputTokens ?? 0) + (helper.usage?.outputTokens ?? 0)),
                      })}
                      {helper.replayed ? ` · ${t('chat.workflow.replayed')}` : ''}
                    </Typography>
                    {active && (helper.state === 'running' || helper.state === 'waiting') && (
                      <>
                        <Tooltip title={t('chat.workflow.stopHelper', { name: label })}>
                          <span><IconButton size="small" aria-label={t('chat.workflow.stopHelper', { name: label })} disabled={busy} onClick={() => void runAction('stop-helper', helper.position)}><ActionIcon.Stop fontSize="inherit" /></IconButton></span>
                        </Tooltip>
                        <Tooltip title={t('chat.workflow.restartHelper', { name: label })}>
                          <span><IconButton size="small" aria-label={t('chat.workflow.restartHelper', { name: label })} disabled={busy} onClick={() => void runAction('restart-helper', helper.position)}><ActionIcon.Restart fontSize="inherit" /></IconButton></span>
                        </Tooltip>
                      </>
                    )}
                  </Box>
                );
              })}
            </Box>
          </Box>
        ))}
      </Box>
      {run.logs.length > 0 && (
        <Box component="ul" aria-label={t('chat.workflow.log')} sx={{ pl: 2, my: 0.5 }}>
          {run.logs.slice(-3).map((line, index) => <li key={`${line.at}-${index}`}><Typography variant="caption">{line.message}</Typography></li>)}
        </Box>
      )}

      <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap', rowGap: 1 }}>
        {run.status === 'running' && (
          <Button size="small" startIcon={<PauseRoundedIcon />} disabled={busy} onClick={() => void runAction('pause')}>{t('chat.workflow.pause')}</Button>
        )}
        {(run.status === 'paused' || run.status === 'waiting_for_go_ahead' || run.status === 'stopped' || run.status === 'failed') && (
          <Button size="small" startIcon={<ActionIcon.Resume />} disabled={busy} onClick={() => void runAction('continue')}>{t('chat.workflow.continue')}</Button>
        )}
        {active && (
          <Button size="small" color="error" startIcon={<ActionIcon.Stop />} disabled={busy} onClick={() => void runAction('stop')}>{t('chat.workflow.stopAll')}</Button>
        )}
        <Button size="small" disabled={busy} onClick={() => setCommandName(commandName === null ? '' : null)}>{t('chat.workflow.saveCommand')}</Button>
        <Button size="small" disabled={busy} onClick={() => void act(async () => {
          const agent = await workflowService.saveAgent(conversationId, run.runId);
          setNotice({ tone: 'success', text: t('chat.workflow.savedAgent', { name: agent.name }) });
        })}>{t('chat.workflow.saveAgent')}</Button>
        <Button size="small" disabled={busy} aria-expanded={script !== null} onClick={() => {
          if (script !== null) { setScript(null); return; }
          void act(async () => setScript(await workflowService.getScript(conversationId, run.runId)));
        }}>{script !== null ? t('chat.workflow.plan.hideScript') : t('chat.workflow.plan.showScript')}</Button>
      </Stack>
      {commandName !== null && (
        <Box component="form" sx={{ display: 'flex', gap: 1, mt: 1, alignItems: 'flex-start' }} onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const saved = await workflowService.saveCommand(conversationId, run.runId, commandName);
            setCommandName(null);
            setNotice({ tone: 'success', text: t('chat.workflow.savedCommand', { name: saved.name }) });
          });
        }}>
          <TextField size="small" autoFocus label={t('chat.workflow.commandName')} helperText={t('chat.workflow.commandNameHelp')}
            value={commandName} onChange={(event) => setCommandName(event.target.value)} />
          <Button type="submit" size="small" variant="contained" disabled={busy || !commandName.trim()}>{t('chat.workflow.save')}</Button>
        </Box>
      )}
      {script !== null && (
        <Box component="pre" aria-label={t('chat.workflow.plan.script')} sx={{ bgcolor: 'action.hover', p: 1, borderRadius: 1, overflow: 'auto', maxHeight: 280, fontSize: '0.75rem', whiteSpace: 'pre-wrap', mt: 1 }}>
          {script}
        </Box>
      )}
      {notice && <Alert severity={notice.tone} sx={{ mt: 1 }}>{notice.text}</Alert>}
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
  const [tick, setTick] = useState(0);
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
    }, () => undefined);
  }, [conversationId, onProgress]);

  useEffect(() => {
    void load();
  }, [load, version, tick]);

  const lingering = lingerUntil > 0;
  useInterval(() => {
    if (document.visibilityState !== 'visible') return;
    setTick((value) => value + 1);
    if (lingering) {
      onProgress?.();
      if (Date.now() > lingerUntil) setLingerUntil(0);
    }
  }, runs.some((run) => ACTIVE.has(run.status) || run.saveProblem) || lingering ? ACTIVE_REFRESH_MS : null);

  const changed = useCallback(() => {
    setTick((value) => value + 1);
    onChanged?.();
  }, [onChanged]);

  if (runs.length === 0) return null;
  return (
    <Box role="region" aria-label={t('chat.workflow.dock')} sx={{ display: 'flex', flexDirection: 'column', gap: 1, px: { xs: 1, sm: 2 }, pb: 1 }}>
      {runs.slice(0, RUNS_SHOWN).map((run) => (
        <RunCard key={run.runId} run={run} conversationId={conversationId} onOpenConversation={onOpenConversation} onChanged={changed} />
      ))}
    </Box>
  );
}
