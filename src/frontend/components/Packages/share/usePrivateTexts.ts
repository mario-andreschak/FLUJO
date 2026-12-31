import { useMemo, useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getPackageService, type PackageSelection } from '@/frontend/services/packages';
import type { ResolvedSelection } from '@/shared/types/package/build';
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

function locationInResolved(location: string, resolved: ResolvedSelection): boolean {
  const match = /^(flow|model|plannedExecution):(.+?)\.(?:node:|description$|baseUrl$|promptTemplate$|displayName$|name$|prompt$|given\.instructions$)/.exec(location);
  if (!match) return true;
  const [, kind, id] = match;
  if (kind === 'flow') return resolved.flowIds.includes(id);
  if (kind === 'model') return resolved.modelIds.includes(id);
  return resolved.plannedExecutionIds.includes(id);
}

interface Found {
  of: PackageSelection;
  proposals: SecretProposal[];
  warnings: string[];
}

/** Texts in what is shared that nobody else should see, and the names that stand in their place. */
export function usePrivateTexts(
  selection: PackageSelection,
  importedNames: readonly string[] | undefined,
  resolved?: ResolvedSelection,
) {
  const [last, setLast] = useState<Found>();
  const [options, setOptions] = useState<LookOptions>({ enableEntropy: false, enableRepoSlug: false });
  const newest = useLatest(selection);
  const looking = useDoing();
  const found = last?.of === selection ? last : undefined;
  const rawProposals = found?.proposals ?? NOTHING;
  const proposals = useMemo(
    () => (resolved ? rawProposals.filter(p => p.source !== 'model' || locationInResolved(p.location, resolved)) : rawProposals),
    [rawProposals, resolved],
  );

  const change = (work: (now: SecretProposal[]) => SecretProposal[]) =>
    setLast(now => ({ of: selection, warnings: found?.warnings ?? [], proposals: work(now?.of === selection ? now.proposals : []) }));

  /** A second look keeps every choice, name and text a person added. */
  const join = (news: SecretProposal[], before: SecretProposal[], keepModel = false) => {
    const known = new Map(before.map(proposal => [proposal.id, proposal]));
    const isChosen = ({ suggestedSecretName, confidence }: SecretProposal) => importedNames ? importedNames.includes(suggestedSecretName) : confidence !== 'low';
    const again = news.map(proposal => {
      const own = known.get(proposal.id);
      return { ...proposal, accepted: own ? own.accepted : isChosen(proposal), suggestedSecretName: own?.suggestedSecretName ?? proposal.suggestedSecretName };
    });
    const ids = new Set(again.map(({ id }) => id));
    return [
      ...again,
      ...before.filter(({ id, source }) => !ids.has(id) && (source === 'manual' || (keepModel && source === 'model'))),
    ];
  };
  const look = (how: Partial<LookOptions> & { modelIdentifier?: string } = {}) =>
    looking.run(() => getPackageService().deriveSecrets(selection, { ...options, ...how }), result => {
      if (newest.current !== selection) return;
      const keepModel = !how.modelIdentifier || (result.warnings?.length ?? 0) > 0;
      setLast(now => ({ of: selection, warnings: result.warnings ?? [], proposals: join(result.proposals, now?.proposals ?? [], keepModel) }));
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
