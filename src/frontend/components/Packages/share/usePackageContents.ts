import { useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLatest } from '@/frontend/hooks/useLatest';
import { getPackageService, type PackageSelection, type ResolveResult } from '@/frontend/services/packages';
import { packageToWizardDraft, parseImportedPackage, type WizardDraft } from '@/shared/types/package/package.import';
import { PART_KINDS, readParts, type Part, type PartKind } from './packageParts';

type Chosen = Required<PackageSelection>;

const MOST_ERRORS = 8;
const idsOf = (parts: Part[] | undefined) => (parts ?? []).map(({ id }) => id);

/** What a person puts into a package, and what comes along because it is needed. */
export function usePackageContents(flowIds: readonly string[]) {
  const { t } = useI18n();
  const parts = useLoaded(readParts, 'parts');
  const checking = useDoing();
  const [chosen, setChosen] = useState<Chosen>({ flowIds: [...flowIds], modelIds: [], mcpServerNames: [], plannedExecutionIds: [] });
  const newest = useLatest(chosen);
  const [imported, setImported] = useState<WizardDraft>();
  const [importErrors, setImportErrors] = useState<string[]>([]);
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
    importErrors,
    /** A package file from earlier brings back what was chosen for it. */
    importFile: async (file: File) => {
      const text = await file.text().catch(() => undefined);
      const read = text === undefined ? { ok: false as const, errors: [t('packages.wizard.readFailed')] } : parseImportedPackage(text);
      setImportErrors(read.ok ? [] : read.errors.slice(0, MOST_ERRORS));
      if (!read.ok) {
        setImported(undefined);
        return undefined;
      }
      const all = parts.value;
      const draft = packageToWizardDraft(read.package, {
        flowIds: idsOf(all?.flowIds), modelIds: idsOf(all?.modelIds), mcpServerNames: idsOf(all?.mcpServerNames), plannedExecutionIds: idsOf(all?.plannedExecutionIds),
      });
      setChosen(draft.selection);
      setImported(draft);
      return draft;
    },

    found: found?.of === chosen ? found.result : undefined,
    failed: checking.failed,
    /** Finds out what the chosen parts need. */
    check: () => checking.run(() => getPackageService().resolve(chosen), result => {
      if (newest.current !== chosen) return;
      setFound({ of: chosen, result });
      setDescriptions(Object.fromEntries((result.globals ?? []).map(({ name, description }) => [name, description ?? ''])));
      setWithoutKeys([]);
    }),

    descriptions,
    describe: (name: string, description: string) => setDescriptions(now => ({ ...now, [name]: description })),
    withoutKeys,
    askForKey: (name: string, isAsked: boolean) => setWithoutKeys(now => isAsked ? now.filter(other => other !== name) : [...now, name]),
  };
}

export type PackageContents = ReturnType<typeof usePackageContents>;
