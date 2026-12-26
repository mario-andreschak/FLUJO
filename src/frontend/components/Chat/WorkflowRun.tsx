'use client';

import React, { useState } from 'react';
import { Alert, Box, Button, IconButton, Stack, Tooltip, Typography } from '@mui/material';
import { Field, MainButton } from '@/frontend/components/ui';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ownWords } from '@/frontend/i18n/ownWords';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { workflowService, type WorkflowAction } from '@/frontend/services/workflows';
import type { WorkflowHelperView, WorkflowRunView } from '@/shared/types/workflow';
import { reasonOf } from '@/frontend/utils/request';
import { Reason } from '@/frontend/components/ui';

/** Above these, a note says that the workflow is large (just a note). */
export const LARGE_WORKFLOW_HELPERS = 25;
export const LARGE_WORKFLOW_TOKENS = 1_500_000;
const ACTIVE: ReadonlySet<string> = new Set(['running', 'paused']);

/** A running helper's time so far is measured to the run's last change, which moves whenever something of it changes. */
function seconds(helper: WorkflowHelperView, now: number): number {
  if (!helper.startedAt) return 0;
  return Math.max(0, Math.round(((helper.endedAt ?? now) - helper.startedAt) / 1000));
}

export const workflowTokens = ({ usage }: Pick<WorkflowRunView, 'usage'>) => usage.inputTokens + usage.outputTokens;

export function isLargeWorkflow(run: Pick<WorkflowRunView, 'helperCount' | 'usage'>): boolean {
  return run.helperCount > LARGE_WORKFLOW_HELPERS || workflowTokens(run) > LARGE_WORKFLOW_TOKENS;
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

/** What one workflow does and everything a person can do about it. Whoever shows it says its name. */
export function WorkflowRun({ run, conversationId, onOpenConversation, onChanged }: {
  run: WorkflowRunView;
  conversationId: string;
  onOpenConversation?: (id: string) => void;
  onChanged: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: React.ReactNode } | null>(null);
  const [commandName, setCommandName] = useState<string | null>(null);
  const [script, setScript] = useState<string | null>(null);
  const now = run.finishedAt ?? run.updatedAt;
  const active = ACTIVE.has(run.status);

  const act = async (work: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
      if (success) setNotice({ tone: 'success', text: success });
      onChanged();
    } catch (error) {
      setNotice({ tone: 'error', text: <Reason says={t('chat.workflow.failed')}>{reasonOf(error)}</Reason> });
    } finally {
      setBusy(false);
    }
  };
  const runAction = (action: WorkflowAction, position?: number) => act(() => workflowService.act(conversationId, run.runId, action, position));

  return (
    <>
      {run.saveProblem && <Alert severity="warning" sx={{ mt: 1 }}>{t(`storage.notSaved.${run.saveProblem}`)}</Alert>}
      {run.pauseReason && run.status !== 'running' && (
        <Typography variant="body2" sx={{ mt: 0.5 }}>{ownWords(run.pauseReason, t)}</Typography>
      )}
      {isLargeWorkflow(run) && (
        <Typography variant="caption" color="warning.main" component="p" sx={{ mt: 0.5 }}>{t('chat.workflow.large')}</Typography>
      )}
      {run.error && <Typography component="div" variant="body2" color="error" sx={{ mt: 0.5 }}><Reason>{run.error}</Reason></Typography>}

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
        {(run.status === 'paused' || run.status === 'stopped' || run.status === 'failed') && (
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
        <Box component="form" sx={{ display: 'flex', flexDirection: 'column', gap: 1, mt: 1, maxWidth: 440 }} onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            const saved = await workflowService.saveCommand(conversationId, run.runId, commandName);
            setCommandName(null);
            setNotice({ tone: 'success', text: t('chat.workflow.savedCommand', { name: saved.name }) });
          });
        }}>
          <Field size="small" autoFocus label={t('chat.workflow.commandName')} help={t('chat.workflow.commandNameHelp')}
            value={commandName} onChange={(event) => setCommandName(event.target.value)} />
          <Box><MainButton type="submit" size="small" disabled={busy || !commandName.trim()}>{t('chat.workflow.save')}</MainButton></Box>
        </Box>
      )}
      {script !== null && (
        <Box component="pre" aria-label={t('chat.workflow.plan.script')} sx={{ bgcolor: 'action.hover', p: 1, borderRadius: 1, overflow: 'auto', maxHeight: 280, typography: 'caption', fontFamily: 'monospace', whiteSpace: 'pre-wrap', mt: 1 }}>
          {script}
        </Box>
      )}
      {notice && <Alert severity={notice.tone} sx={{ mt: 1 }}>{notice.text}</Alert>}
    </>
  );
}
