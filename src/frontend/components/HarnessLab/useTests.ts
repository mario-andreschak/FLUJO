'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import isEqual from 'lodash/isEqual';
import { useInterval } from '@/frontend/hooks/timing';
import { useInOrder } from '@/frontend/hooks/useInOrder';
import { flowService } from '@/frontend/services/flow';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { HarnessInput, HarnessInputDraft, HarnessRun, HarnessRunPage, HarnessRunRow, HarnessRunView } from '@/shared/types/harness';
import type { RunAction } from './RunEvidence';
import { newDraft } from './NewTest';
import { keptTests, type KeptTests } from './keptTests';
import { harnessRequest, problemOf, type ModelOption, type Problem, type ProfileAction, type ProfileView, type TargetOption } from './harnessApi';

const REFRESH_MS = 2_000;
const LIST_REFRESH_MS = 10_000;

/** One AI step of one agent, for the page of that agent. */
export interface ImprovedStep { flowId: string; nodeId: string }

function startOption(targets: TargetOption[], { flowId, nodeId }: Partial<ImprovedStep>): TargetOption | undefined {
  if (nodeId) return targets.find(({ target }) => target.kind === 'flow' && target.flowId === flowId && target.nodeId === nodeId);
  const query = new URLSearchParams(window.location.search);
  return targets.find(({ target }) => target.kind === 'flow' ? target.flowId === query.get('flowId')
    : target.personaId === query.get('personaId') && (!query.get('behaviorId') || target.behaviorId === query.get('behaviorId')));
}

/** What was written for this step before, with the instructions the step has now. */
function draftFor(option: TargetOption | undefined, models: ModelOption[], kept: KeptTests): HarnessInput {
  const fresh = newDraft(option, models), saved = kept.read(option?.id);
  if (!saved) return fresh;
  const { modelId, basePrompt, ...rest } = { ...fresh, ...saved };
  return { ...rest, target: fresh.target, basePrompt: option ? fresh.basePrompt : basePrompt,
    modelId: models.some(({ id }) => id === modelId) ? modelId : fresh.modelId };
}

/** The tests of one step, or of every agent, and what can be done with them. */
export function useTests({ flowId, nodeId }: Partial<ImprovedStep>) {
  const [workspace] = useState(getSelectedWorkspace);
  const [models, setModels] = useState<ModelOption[]>([]);
  const [targets, setTargets] = useState<TargetOption[]>([]);
  const [profiles, setProfiles] = useState<ProfileView[]>([]);
  const [runs, setRuns] = useState<HarnessRunRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<HarnessInput>();
  const [replaced, setReplaced] = useState<HarnessInput>();
  const kept = useRef<KeptTests>(undefined);
  const [run, setRun] = useState<HarnessRunView>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const [deleted, setDeleted] = useState<{ trashId: string; name: string }[]>([]);
  const older = useRef(false);
  /** On the page of an agent only the tests of its step are shown. */
  const onlyOf = useRef<string | undefined>(undefined);
  const option = targets.find(item => item.id === selected);
  const shownDraft = draft && option && draft.basePrompt !== option.prompt ? { ...draft, basePrompt: option.prompt } : draft;
  const isBegun = shownDraft !== undefined && !isEqual(shownDraft, newDraft(option, models));

  const askForProfiles = useInOrder(), askForRuns = useInOrder();

  const loadProfiles = useCallback((signal?: AbortSignal) => {
    const isUpToDate = askForProfiles();
    return harnessRequest<{ targets: TargetOption[]; profiles: ProfileView[] }>(workspace, '/profiles', { signal }).then(data => {
      if (isUpToDate()) { setTargets(data.targets); setProfiles(data.profiles); }
      return data;
    });
  }, [workspace, askForProfiles]);
  const loadRuns = useCallback((signal?: AbortSignal) => {
    const isUpToDate = askForRuns();
    return harnessRequest<HarnessRunPage & { models: ModelOption[] }>(workspace, onlyOf.current ? `?${new URLSearchParams({ profileId: onlyOf.current })}` : '', { signal }).then(data => {
      if (!isUpToDate()) return data;
      setModels(data.models);
      // The newest page comes first again; pages that were asked for stay below it.
      const last = data.runs.at(-1);
      const seen = new Set(data.runs.map(row => row.id));
      setRuns(shown => [...data.runs, ...shown.filter(row => last !== undefined && !seen.has(row.id)
        && (row.createdAt < last.createdAt || (row.createdAt === last.createdAt && row.id < last.id)))]);
      if (data.next === null) older.current = false;
      setNext(current => data.next === null ? null : older.current ? current : data.next);
      return data;
    });
  }, [workspace, askForRuns]);

  useEffect(() => {
    const controller = new AbortController();
    void loadProfiles(controller.signal).then(async data => {
      const start = startOption(data.targets, { flowId, nodeId });
      if (nodeId) onlyOf.current = start?.id;
      const [list, saved] = await Promise.all([loadRuns(controller.signal), keptTests()]);
      kept.current = saved;
      setSelected(start?.id ?? '');
      setDraft(draftFor(start, list.models, saved));
    }).catch(cause => { if (!controller.signal.aborted) setProblem(problemOf(cause)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [loadRuns, loadProfiles, flowId, nodeId]);

  useEffect(() => {
    const onOtherWindow = ({ key }: StorageEvent) => {
      if (kept.current && key === kept.current.keyOf(option?.id)) setDraft(draftFor(option, models, kept.current));
    };
    window.addEventListener('storage', onOtherWindow);
    return () => window.removeEventListener('storage', onOtherWindow);
  }, [option, models]);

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
  /** Writes the test, or an empty one, and keeps it on this device. */
  function write(test: HarnessInput | undefined, of = option) {
    setDraft(test ?? newDraft(of, models));
    try { kept.current!.write(of?.id, test); }
    catch (cause) { setProblem(problemOf(cause)); }
  }
  const open = (id: string) => perform(async () => setRun(await harnessRequest<HarnessRunView>(workspace, `/${id}`)));
  const act = (action: RunAction) => perform(async () => {
    setRun(await harnessRequest<HarnessRunView>(workspace, `/${run!.id}`, { body: { action } }));
    if (action === 'promote') flowService.forgetFlows();
    await Promise.all([loadRuns(), loadProfiles()]);
  });
  const change = (action: ProfileAction) => perform(async () => {
    await harnessRequest(workspace, '/profiles', { body: action });
    if (action.action === 'activate') flowService.forgetFlows();
    const data = await loadProfiles();
    const current = data.targets.find(item => item.id === selected);
    if (current) setDraft(kept => kept && { ...kept, basePrompt: current.prompt });
  });
  const again = () => perform(async () => {
    const [full, { targets: found }, list] = await Promise.all([
      harnessRequest<HarnessRun>(workspace, `/${run!.id}?download=1`),
      loadProfiles(),
      loadRuns(),
    ]);
    const same = found.find(item => JSON.stringify(item.target) === JSON.stringify(full.input.target));
    const modelId = list.models.some(({ id }) => id === full.input.modelId)
      ? full.input.modelId
      : newDraft(same, list.models).modelId;
    setSelected(same?.id ?? '');
    setReplaced(kept.current!.read(same?.id) && draftFor(same, list.models, kept.current!));
    write({ ...full.input, modelId, target: same?.target, basePrompt: same?.prompt ?? full.input.basePrompt }, same);
    setRun(undefined);
  });
  const start = (request: { id: string; input: HarnessInputDraft }) => perform(async () => {
    setRun(await harnessRequest<HarnessRunView>(workspace, '', { body: request }));
    write(undefined);
    setReplaced(undefined);
    await loadRuns();
  });
  const choose = (id: string) => {
    setSelected(id);
    setRun(undefined);
    setReplaced(undefined);
    setDraft(draftFor(targets.find(item => item.id === id), models, kept.current!));
  };
  const showOlder = () => perform(async () => {
    const page = await harnessRequest<HarnessRunPage>(workspace, `?${new URLSearchParams({ cursor: next!, ...(onlyOf.current ? { profileId: onlyOf.current } : {}) })}`);
    older.current = true;
    setRuns(shown => {
      const seen = new Set(shown.map(row => row.id));
      return [...shown, ...page.runs.filter(row => !seen.has(row.id))];
    });
    setNext(page.next);
  });
  const remove = ({ id, name }: { id: string; name: string }) => perform(async () => {
    const { trashId } = await harnessRequest<{ trashId?: string }>(workspace, `/${id}`, { method: 'DELETE' });
    const isUpToDate = askForRuns();
    if (isUpToDate()) setRuns(shown => shown.filter(row => row.id !== id));
    setRun(shown => shown?.id === id ? undefined : shown);
    if (trashId) setDeleted(shown => [...shown, { trashId, name }]);
  });

  return {
    workspace, models, targets, profiles, runs, hasOlder: next !== null, option, draft: shownDraft, isBegun, replaced, run, loading, busy, problem, deleted,
    write,
    startOver: () => { setReplaced(shownDraft); write(undefined); },
    bringBack: () => { setReplaced(isBegun ? shownDraft : undefined); write(replaced); },
    closeRun: () => setRun(undefined),
    closeProblem: () => setProblem(undefined),
    closeDeleted: (trashId: string) => setDeleted(shown => shown.filter(notice => notice.trashId !== trashId)),
    reload: () => perform(async () => { await loadRuns(); }),
    choose, open, act, change, again, start, showOlder, remove,
  };
}
