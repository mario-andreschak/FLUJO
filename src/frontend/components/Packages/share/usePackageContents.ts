import { useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useReading } from '@/frontend/hooks/useReading';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getPackageService, type PackageSelection, type ResolveResult } from '@/frontend/services/packages';
import { packageToWizardDraft, parseImportedPackage, type WizardDraft } from '@/shared/types/package/package.import';
import type { PackageReadProblem } from '@/shared/types/package/package.read';
import { PART_KINDS, readParts, type Part, type PartKind } from './packageParts';

type Chosen = Required<PackageSelection>;

const idsOf = (parts: Part[] | undefined) => (parts ?? []).map(({ id }) => id);

/** What a person puts into a package, and what comes along because it is needed. */
export function usePackageContents(flowIds: readonly string[]) {
  const parts = useReading('parts', readParts);
  const checking = useDoing();
  const [chosen, setChosen] = useState<Chosen>({ flowIds: [...flowIds], modelIds: [], mcpServerNames: [], plannedExecutionIds: [] });
  const newest = useLatest(chosen);
  const [imported, setImported] = useState<WizardDraft>();
  const [importProblem, setImportProblem] = useState<PackageReadProblem>();
  const [found, setFound] = useState<{ of: PackageSelection; result: ResolveResult }>();
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [withoutKeys, setWithoutKeys] = useState<readonly string[]>([]);

  return {
    parts,
    chosen,
    isEmpty: PART_KINDS.every(kind => chosen[kind].length === 0),
    toggle: (kind: PartKind, id: string) => setChosen(now => ({
      ...now, [kind]: now[kind].includes(id) ? now[kind].filter(other => other !== id) : [...now[kind], id],
    })),

    imported,
    importProblem,
    /** A package file from earlier brings back what was chosen for it. */
    importFile: async (file: File) => {
      const read = parseImportedPackage(await file.text().catch(() => ''));
      setImportProblem(read.ok ? undefined : read.problem);
      if (!read.ok) {
        setImported(undefined);
        return undefined;
      }
      const all = parts.value;
      const draft = packageToWizardDraft(read.package, {
        flowIds: idsOf(all?.flowIds),
        modelIds: idsOf(all?.modelIds),
        mcpServerNames: idsOf(all?.mcpServerNames),
        mcpServers: (all?.mcpServerNames ?? []).map(({ id, formerNames }) => ({
          name: id,
          ...(formerNames ? { formerNames } : {}),
        })),
        plannedExecutionIds: idsOf(all?.plannedExecutionIds),
      });
      setChosen(draft.selection);
      setImported(draft);
      setDescriptions(draft.globalDescriptions);
      setWithoutKeys(draft.excludedSecrets);
      return draft;
    },

    found: found?.of === chosen ? found.result : undefined,
    failed: checking.failed,
    /** Finds out what the chosen parts need. */
    check: () => checking.run(() => getPackageService().resolve(chosen), result => {
      if (newest.current !== chosen) return;
      setFound({ of: chosen, result });
      setDescriptions(now => Object.fromEntries((result.globals ?? []).map(({ name, description }) => [name, now[name] ?? description ?? ''])));
      setWithoutKeys(now => now.filter(name => (result.secrets ?? []).some(secret => secret.name === name)));
    }),

    descriptions,
    describe: (name: string, description: string) => setDescriptions(now => ({ ...now, [name]: description })),
    withoutKeys,
    askForKey: (name: string, isAsked: boolean) => setWithoutKeys(now => isAsked ? now.filter(other => other !== name) : [...now, name]),
  };
}

export type PackageContents = ReturnType<typeof usePackageContents>;
