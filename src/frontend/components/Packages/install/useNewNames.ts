import { useMemo, useState } from 'react';
import type { PackageFlowInfo, PackageTriggerInfo } from '@/shared/types/package/install';
import { buildRenamePreview, validateRenameMap, type RenameCandidate, type RenameRule } from '@/utils/shared/packageRename';

const AS_IT_IS: RenameRule = { mode: 'none' };

function useNewNamesOf(candidates: RenameCandidate[], label: string) {
  const [rule, setRule] = useState(AS_IT_IS);
  const [typed, setTyped] = useState<Record<string, string>>({});
  return useMemo(() => {
    const { items, ruleError } = buildRenamePreview(candidates, rule);
    const names = Object.fromEntries(items.map(({ key, renamed }) => [key, typed[key] ?? renamed]));
    const map = Object.fromEntries(candidates.filter(({ key, original }) => names[key] !== original).map(({ key }) => [key, names[key]]));
    return {
      candidates,
      rule,
      ruleError,
      names,
      map,
      errors: ruleError ? [ruleError] : validateRenameMap(map, candidates, { label }),
      changeRule: (change: Partial<RenameRule>) => setRule(now => ({ ...now, ...change })),
      rename: (key: string, name: string) => setTyped(now => ({ ...now, [key]: name })),
    };
  }, [candidates, rule, typed, label]);
}

/** Other names for what a package brings: one rule for all of them, or a name for each. */
export function useNewNames(flows: readonly PackageFlowInfo[] | undefined, triggers: readonly PackageTriggerInfo[] | undefined) {
  const agents = useNewNamesOf(useMemo(() => (flows ?? []).map(({ localId, name }) => ({ key: localId, original: name, kind: 'flow' as const })), [flows]), 'flow');
  const automations = useNewNamesOf(useMemo(() => (triggers ?? []).map(({ key, name }) => ({ key, original: name, kind: 'plannedExecution' as const })), [triggers]), 'trigger');
  return { agents, automations, errors: [...agents.errors, ...automations.errors] };
}

export type NewNames = ReturnType<typeof useNewNames>;
