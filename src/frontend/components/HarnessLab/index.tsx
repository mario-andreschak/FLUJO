'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Box, Button, ButtonBase, Chip, CircularProgress, IconButton, MenuItem, Paper, Stack, TextField, Tooltip, Typography } from '@mui/material';
import { AutoFixHighRounded } from '@mui/icons-material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { HarnessInput, HarnessRun, HarnessRunPage, HarnessRunRow, HarnessRunView } from '@/shared/types/harness';
import PageHeader from '@/frontend/components/shared/PageHeader';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import Question from '@/frontend/components/ui/Question';
import RunEvidence, { runStateKey, type RunAction } from './RunEvidence';
import TargetVersions from './TargetVersions';
import NewTest, { newDraft } from './NewTest';
import ProblemNote from './ProblemNote';
import { harnessRequest, problemOf, type ModelOption, type Problem, type ProfileAction, type ProfileView, type TargetOption } from './harnessApi';

const REFRESH_MS = 2_000;
const LIST_REFRESH_MS = 10_000;
const card = { p: { xs: 2, md: 3 } };

/** One AI step of one agent, for the page of that agent. */
export interface ImprovedStep { flowId: string; nodeId: string }

function startOption(targets: TargetOption[], { flowId, nodeId }: Partial<ImprovedStep>): TargetOption | undefined {
  if (nodeId) return targets.find(({ target }) => target.kind === 'flow' && target.flowId === flowId && target.nodeId === nodeId);
  const query = new URLSearchParams(window.location.search);
  return targets.find(({ target }) => target.kind === 'flow' ? target.flowId === query.get('flowId')
    : target.personaId === query.get('personaId') && (!query.get('behaviorId') || target.behaviorId === query.get('behaviorId')));
}

export default function ImproveAgents({ flowId, nodeId }: Partial<ImprovedStep>) {
  const { t, formatDate } = useI18n();
  const [workspace] = useState(getSelectedWorkspace);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [targets, setTargets] = useState<TargetOption[]>([]);
  const [profiles, setProfiles] = useState<ProfileView[]>([]);
  const [runs, setRuns] = useState<HarnessRunRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<HarnessInput>();
  const [run, setRun] = useState<HarnessRunView>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [deleting, setDeleting] = useState<{ id: string; name: string }>();
  const older = useRef(false);
  /** On the page of an agent only the tests of its step are shown. */
  const onlyOf = useRef<string | undefined>(undefined);
  const option = targets.find(item => item.id === selected);

  const loadProfiles = useCallback((signal?: AbortSignal) =>
    harnessRequest<{ targets: TargetOption[]; profiles: ProfileView[] }>(workspace, '/profiles', { signal }).then(data => {
      setTargets(data.targets); setProfiles(data.profiles);
      return data;
    }), [workspace]);
  const loadRuns = useCallback((signal?: AbortSignal) =>
    harnessRequest<HarnessRunPage & { models: ModelOption[] }>(workspace, onlyOf.current ? `?${new URLSearchParams({ profileId: onlyOf.current })}` : '', { signal }).then(data => {
      setModels(data.models);
      // The newest page comes first again; pages that were asked for stay below it.
      setRuns(shown => [...data.runs, ...shown.filter(row => data.runs.length > 0 && row.createdAt < data.runs.at(-1)!.createdAt)]);
      setNext(current => older.current ? current : data.next);
      return data;
    }), [workspace]);

  useEffect(() => {
    const controller = new AbortController();
    void loadProfiles(controller.signal).then(async data => {
      const start = startOption(data.targets, { flowId, nodeId });
      if (nodeId) onlyOf.current = start?.id;
      const list = await loadRuns(controller.signal);
      setSelected(start?.id ?? '');
      setDraft(newDraft(start, list.models));
    }).catch(cause => { if (!controller.signal.aborted) setProblem(problemOf(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadRuns, loadProfiles, flowId, nodeId]);

  const working = run?.status === 'pending' && !run.paused;
  useInterval(() => {
    if (busy || !run || document.hidden) return;
    void harnessRequest<HarnessRunView>(workspace, `/${run.id}`).then(async latest => {
      setRun(current => current?.id === latest.id && current.updatedAt <= latest.updatedAt ? latest : current);
      if (latest.status !== 'pending' || latest.paused) await Promise.all([loadRuns(), loadProfiles()]);
    }).catch(() => undefined);
  }, working ? REFRESH_MS : null);
  useInterval(() => { if (!busy && !document.hidden) void loadRuns().catch(() => undefined); },
    runs.some(row => row.status === 'pending' && !row.paused) ? LIST_REFRESH_MS : null);

  async function perform(action: () => Promise<void>) {
    setBusy(true); setProblem(undefined);
    try { await action(); }
    catch (cause) { setProblem(problemOf(cause)); }
    finally { setBusy(false); }
  }
  const open = (id: string) => perform(async () => setRun(await harnessRequest<HarnessRunView>(workspace, `/${id}`)));
  const act = (action: RunAction) => perform(async () => {
    setRun(await harnessRequest<HarnessRunView>(workspace, `/${run!.id}`, { body: { action } }));
    await Promise.all([loadRuns(), loadProfiles()]);
  });
  const change = (action: ProfileAction) => perform(async () => {
    await harnessRequest(workspace, '/profiles', { body: action });
    const data = await loadProfiles();
    const current = data.targets.find(item => item.id === selected);
    if (current) setDraft(kept => kept && { ...kept, basePrompt: current.prompt });
  });
  const again = () => perform(async () => {
    const full = await harnessRequest<HarnessRun>(workspace, `/${run!.id}?download=1`);
    const { targets: found } = await loadProfiles();
    const same = found.find(item => JSON.stringify(item.target) === JSON.stringify(full.input.target));
    setSelected(same?.id ?? '');
    setDraft({ ...full.input, target: same?.target, basePrompt: same?.prompt ?? full.input.basePrompt });
    setRun(undefined);
  });
  const remove = ({ id }: { id: string }) => perform(async () => {
    setDeleting(undefined);
    await harnessRequest(workspace, `/${id}`, { method: 'DELETE' });
    setRuns(shown => shown.filter(row => row.id !== id));
    setRun(shown => shown?.id === id ? undefined : shown);
  });

  return <Box sx={{ minHeight: '100%' }}>
    {!nodeId && <PageHeader titleKey="harness.title" descriptionKey="harness.description" maxWidth={1250} icon={AutoFixHighRounded} />}
    <Stack spacing={3} sx={nodeId ? undefined : { p: { xs: 2, md: 3 }, maxWidth: 1250, mx: 'auto' }}>
      {problem && <ProblemNote problem={problem} onClose={() => setProblem(undefined)} />}
      {loading ? <CircularProgress aria-label={t('common.loading')} /> : nodeId && !option ? <Typography color="textSecondary">{t('harness.stepNotReady')}</Typography> : <>
        <Paper variant="outlined" sx={card}>
          <Stack spacing={2}>
            {!nodeId && <TextField select label={t('harness.target')} value={option ? selected : ''} disabled={busy} slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
              onChange={event => {
                setSelected(event.target.value); setRun(undefined);
                setDraft(newDraft(targets.find(item => item.id === event.target.value), models));
              }}>
              <MenuItem value="">{t('harness.scratch')}</MenuItem>
              {targets.map(item => <MenuItem key={item.id} value={item.id}>{item.label}</MenuItem>)}
            </TextField>}
            {option && <TargetVersions key={option.id} option={option} profile={profiles.find(item => item.id === selected)} models={models} busy={busy}
              onChange={action => void change(action)} onExperiment={id => void open(id)} />}
          </Stack>
        </Paper>
        <Paper variant="outlined" sx={card}>
          {run ? <Stack spacing={2}>
            <Button sx={{ alignSelf: 'flex-start' }} onClick={() => setRun(undefined)}>{t('harness.new')}</Button>
            <RunEvidence key={run.id} run={run} modelName={models.find(model => model.id === run.model.id)?.label ?? run.model.name}
              inUse={profiles.some(({ versions, activeVersionId }) => versions.some(version => version.id === activeVersionId && version.experimentId === run.id))} busy={busy} workspace={workspace} onAction={action => void act(action)} onAgain={() => void again()} onDelete={() => setDeleting({ id: run.id, name: run.input.name })} />
          </Stack> : draft && <NewTest workspace={workspace} option={option} models={models} draft={draft} busy={busy} onChange={setDraft}
            onStart={request => void perform(async () => {
              setRun(await harnessRequest<HarnessRunView>(workspace, '', { body: request }));
              await loadRuns();
            })} />}
        </Paper>
        {runs.length > 0 && <Paper variant="outlined" sx={card}>
          <Typography variant="h5" component="h2" gutterBottom>{t('harness.history')}</Typography>
          <Stack component="ul" spacing={0.5} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {runs.map(row => <Box component="li" key={row.id} sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}>
              <ButtonBase disabled={busy} onClick={() => void open(row.id)} aria-current={row.id === run?.id}
                sx={{ flex: 1, minWidth: 0, justifyContent: 'flex-start', gap: 1, flexWrap: 'wrap', textAlign: 'start', p: 1, borderRadius: 1, bgcolor: row.id === run?.id ? 'action.selected' : undefined, '&:hover': { bgcolor: 'action.hover' } }}>
                <Typography component="span" sx={{ overflowWrap: 'anywhere' }}>{row.name}</Typography>
                <Chip size="small" label={t(runStateKey(row))} />
                {row.used && <Chip size="small" color="success" label={t('harness.used')} />}
                {row.eligible && !row.used && <Chip size="small" color="primary" label={t('harness.better')} />}
                <Typography component="span" variant="body2" color="text.secondary">{formatDate(row.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</Typography>
              </ButtonBase>
              <Tooltip title={t('harness.delete')}><span>
                <IconButton disabled={busy} aria-label={t('harness.deleteOne', { name: row.name })} onClick={() => setDeleting(row)}><ActionIcon.Delete /></IconButton>
              </span></Tooltip>
            </Box>)}
          </Stack>
          {next && <Button disabled={busy} onClick={() => void perform(async () => {
            const page = await harnessRequest<HarnessRunPage>(workspace, `?${new URLSearchParams({ cursor: next, ...(onlyOf.current ? { profileId: onlyOf.current } : {}) })}`);
            older.current = true;
            setRuns(shown => [...shown, ...page.runs]); setNext(page.next);
          })}>{t('harness.showOlder')}</Button>}
        </Paper>}
      </>}
    </Stack>
    {deleting && <Question open title={t('common.deleteConfirm.title', { name: deleting.name })} description={t('common.deleteConfirm.body')}
      actionLabel={t('harness.delete')} safeLabel={t('common.cancel')} onAction={() => void remove(deleting)} onClose={() => setDeleting(undefined)} />}
  </Box>;
}
