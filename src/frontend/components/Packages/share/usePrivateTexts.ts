import { useMemo, useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getPackageService, type PackageSelection } from '@/frontend/services/packages';
import type { SecretProposal } from '@/shared/types/package/secretProposal';

/** The same text in several places. One choice counts for all of them. */
export interface PrivateText extends SecretProposal {
  ids: string[];
  places: string[];
}

interface LookOptions {
  enableEntropy: boolean;
  enableRepoSlug: boolean;
}

function grouped(proposals: readonly SecretProposal[]): PrivateText[] {
  const groups = new Map<string, PrivateText>();
  for (const proposal of proposals) {
    const key = `${proposal.kind}::${proposal.excerpt}`;
    const group = groups.get(key) ?? { ...proposal, ids: [], places: [] };
    group.ids.push(proposal.id);
    group.places.push(proposal.location);
    groups.set(key, group);
  }
  return [...groups.values()];
}

const NOTHING: SecretProposal[] = [];

function locationStillIn(location: string, before: PackageSelection | undefined, now: PackageSelection): boolean {
  if (!before || before === now) return true;
  const match = /^(flow|model|plannedExecution):([^.]+)\./.exec(location);
  if (!match) return true;
  const [, kind, id] = match;
  if (kind === 'plannedExecution') return (now.plannedExecutionIds ?? []).includes(id);
  if (kind === 'flow') {
    const beforeFlows = before.flowIds ?? [];
    const nowFlows = now.flowIds ?? [];
    return beforeFlows.includes(id)
      ? nowFlows.includes(id)
      : beforeFlows.every(flowId => nowFlows.includes(flowId));
  }
  const beforeModels = before.modelIds ?? [];
  const nowModels = now.modelIds ?? [];
  return beforeModels.includes(id)
    ? nowModels.includes(id)
    : beforeModels.every(modelId => nowModels.includes(modelId));
}

interface Found {
  of: PackageSelection;
  proposals: SecretProposal[];
  warnings: string[];
}

/** Texts in what is shared that nobody else should see, and the names that stand in their place. */
export function usePrivateTexts(selection: PackageSelection, importedNames: readonly string[] | undefined) {
  const [last, setLast] = useState<Found>();
  const [options, setOptions] = useState<LookOptions>({ enableEntropy: false, enableRepoSlug: false });
  const newest = useLatest(selection);
  const looking = useDoing();
  const found = last?.of === selection ? last : undefined;
  const proposals = found?.proposals ?? NOTHING;

  const change = (work: (now: SecretProposal[]) => SecretProposal[]) =>
    setLast(now => ({ of: selection, warnings: found?.warnings ?? [], proposals: work(now?.of === selection ? now.proposals : []) }));

  /** A second look keeps every choice, name and text a person added. */
  const join = (news: SecretProposal[], before: SecretProposal[], beforeSelection?: PackageSelection, keepModel = false) => {
    const known = new Map(before.map(proposal => [proposal.id, proposal]));
    const isChosen = ({ suggestedSecretName, confidence }: SecretProposal) => importedNames ? importedNames.includes(suggestedSecretName) : confidence !== 'low';
    const again = news.map(proposal => {
      const own = known.get(proposal.id);
      return { ...proposal, accepted: own ? own.accepted : isChosen(proposal), suggestedSecretName: own?.suggestedSecretName ?? proposal.suggestedSecretName };
    });
    const ids = new Set(again.map(({ id }) => id));
    return [
      ...again,
      ...before.filter(({ id, source, location }) =>
        !ids.has(id) && (source === 'manual' || (keepModel && source === 'model' && locationStillIn(location, beforeSelection, selection))),
      ),
    ];
  };
  const look = (how: Partial<LookOptions> & { modelIdentifier?: string } = {}) =>
    looking.run(() => getPackageService().deriveSecrets(selection, { ...options, ...how }), result => {
      if (newest.current !== selection) return;
      const keepModel = !how.modelIdentifier || (result.warnings?.length ?? 0) > 0;
      setLast(now => ({ of: selection, warnings: result.warnings ?? [], proposals: join(result.proposals, now?.proposals ?? [], now?.of, keepModel) }));
    });

  return {
    texts: useMemo(() => grouped(proposals), [proposals]),
    accepted: proposals.filter(({ accepted }) => accepted),
    warnings: found?.warnings ?? [],
    options,
    isLooking: looking.isBusy,
    hasLooked: found !== undefined,
    failed: looking.failed,
    look,
    lookAlsoFor: (more: Partial<LookOptions>) => {
      setOptions(now => ({ ...now, ...more }));
      void look(more);
    },
    change: (ids: readonly string[], news: Partial<SecretProposal>) =>
      change(now => now.map(proposal => ids.includes(proposal.id) ? { ...proposal, ...news } : proposal)),
    choose: (accepted: boolean) => change(now => now.map(proposal => ({ ...proposal, accepted }))),
    add: (proposal: SecretProposal) => change(now => now.some(({ id }) => id === proposal.id) ? now : [proposal, ...now]),
  };
}

export type PrivateTexts = ReturnType<typeof usePrivateTexts>;
