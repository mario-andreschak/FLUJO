import { useMemo, useState } from 'react';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { packageService, type InstallSummary } from '@/frontend/services/packages';
import type { PackageValueUse } from '@/shared/types/package/install';
import { useNewNames } from './useNewNames';

/** Values more than one agent uses are kept in Settings. */
async function saveValues(variables: Record<string, { value: string; metadata: { isSecret: boolean } }>) {
  if (Object.keys(variables).length === 0) return;
  const answer = await fetch('/api/env', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'setAll', variables }),
  });
  if (answer.ok) return;
  const body = await answer.json().catch(() => undefined);
  throw new Error(body?.error ?? `HTTP ${answer.status}`);
}

/** Looks into a package without changing anything here, and installs it as the person wants it. */
export function useInstall({ packageId, version, onInstalled }: { packageId: string; version?: string; onInstalled: () => void }) {
  const look = useLoaded(useMemo(() => () => packageService.installFromRegistry({ packageId, version, consentGranted: false }), [packageId, version]), 'look');
  const package_ = look.value;
  const inside = package_?.preview;
  const names = useNewNames(inside?.flowDetails, inside?.triggerDetails);
  const [ais, setAis] = useState<Record<string, string>>({});
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [values, setValues] = useState<Record<string, string>>({});
  const [result, setResult] = useState<InstallSummary>();
  const doing = useDoing();

  /** One of the AIs here, or '' for the one the package brings. */
  const aiFor = (id: string) => ais[id] ?? inside?.modelMappings?.[id] ?? inside?.installedModels[0]?.id ?? '';
  const isInstalled = ({ type, name }: PackageValueUse) =>
    type !== 'model' || (inside?.models ?? []).some(model => model.displayName === name && aiFor(model.id) === '');
  /** An AI the person replaced with one of the AIs here gets nothing. */
  const needed = <Info extends { usedBy: PackageValueUse[] }>(all: Info[] = []): Info[] =>
    all.flatMap(info => info.usedBy.length === 0 || info.usedBy.some(isInstalled) ? [{ ...info, usedBy: info.usedBy.filter(isInstalled) }] : []);

  const install = async () => {
    await saveValues(Object.fromEntries((inside?.globalDetails ?? [])
      .filter(({ name }) => values[name]?.trim())
      .map(({ name, isSecret }) => [name, { value: values[name].trim(), metadata: { isSecret } }])));
    const summary = await packageService.installFromRegistry({
      packageId,
      version: package_?.package?.version ?? version,
      reviewDigest: package_?.reviewDigest,
      secrets: keys,
      modelMappings: Object.fromEntries((inside?.models ?? []).map(({ id }) => [id, aiFor(id)]).filter(([, ai]) => ai)),
      renames: { flows: names.agents.map, plannedExecutions: names.automations.map },
      consentGranted: true,
    });
    if (summary.ok) onInstalled();
    return summary;
  };

  return {
    look,
    names,
    aiFor,
    chooseAi: (id: string, ai: string) => setAis(now => ({ ...now, [id]: ai })),
    neededKeys: needed(inside?.secretDetails),
    keys,
    typeKey: (key: string, value: string) => setKeys(now => ({ ...now, [key]: value })),
    neededValues: needed(inside?.globalDetails),
    values,
    typeValue: (name: string, value: string) => setValues(now => ({ ...now, [name]: value })),
    isBusy: doing.isBusy,
    failed: doing.failed,
    install: () => void doing.run(install, setResult),
    result,
    tryAgain: () => { setResult(undefined); look.readAgain(); },
  };
}

export type Install = ReturnType<typeof useInstall>;
