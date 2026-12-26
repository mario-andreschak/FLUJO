import { namedInWords, type NamedApp } from '@/frontend/utils/shippedApps';
import { useEffect, useState } from 'react';
import { distinctNames } from '@/utils/shared/distinctNames';
import type { FleetCopyItem } from '@/shared/types/fleet';
import { isModelAdapter, isModelProvider, resolveModelAdapter, type ModelAdapter } from '@/shared/types/model/provider';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API } from '../api';
import { SETTING_LABELS } from '../settingNames';

export interface LocalItem {
  item: FleetCopyItem;
  label: string;
  /** The label in the person's language, when the page knows the item (settings). */
  labelKey?: TranslationKey;
  hint?: string;
}

export interface LocalItems {
  models: LocalItem[];
  agents: LocalItem[];
  personas: LocalItem[];
  tools: LocalItem[];
  logins: LocalItem[];
  settings: LocalItem[];
  /** An Antigravity sign-in exists here; it is never copied. */
  hasAntigravity: boolean;
  /** Lists that could not be read (shown, never silently empty). */
  failed: Array<'models' | 'agents' | 'personas' | 'tools' | 'settings'>;
}

/** An item's name in the person's language. */
export const itemLabel = (entry: LocalItem, t: Translator) => (entry.labelKey ? t(entry.labelKey) : entry.label);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function readList(url: string): Promise<unknown[] | null> {
  try {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

async function readSettings(): Promise<string[] | null> {
  try {
    const response = await fetch(FLEET_API.copyableSettings, { cache: 'no-store' });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return isRecord(body) && Array.isArray(body.settings) ? body.settings.filter((key): key is string => typeof key === 'string') : null;
  } catch {
    return null;
  }
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : null);

/** What each model or agent is called in the list, by id. */
function shownNames(records: Array<Record<string, unknown>>): Map<string, string> {
  return distinctNames(records.flatMap((record) => {
    const id = text(record.id);
    if (!id) return [];
    const name = text(record.displayName) ?? text(record.name) ?? id;
    return [{ id, name, folder: text(record.folder) ?? undefined, apiName: text(record.apiName) ?? undefined }];
  }), (item) => item.name, [(item) => item.folder]);
}

/** Which program drives a model (the provider decides when no adapter was saved), e.g. `claude-cli` for a Claude login. */
export function adapterOf(model: Record<string, unknown>): ModelAdapter {
  if (isModelAdapter(model.adapter)) return model.adapter;
  if (model.provider === 'codex') return 'codex-cli';
  if (model.provider === 'claude-subscription') return 'claude-cli';
  return resolveModelAdapter(isModelProvider(model.provider) ? model.provider : undefined);
}

/**
 * What this computer has that can be copied to another machine. Antigravity models are listed (their settings copy);
 * their Google sign-in never does, so it is not offered as a login. Settings are the ones the server allows to copy
 * that have a value here.
 */
async function loadLocalItems(): Promise<LocalItems> {
  const [models, flows, personas, servers, settings] = await Promise.all([
    readList('/api/model'), readList('/api/flow'), readList('/v1/personas'), readList('/api/mcp/servers'), readSettings(),
  ]);
  const failed: LocalItems['failed'] = [];
  if (!models) failed.push('models');
  if (!flows) failed.push('agents');
  if (!personas) failed.push('personas');
  if (!servers) failed.push('tools');
  if (!settings) failed.push('settings');
  const modelRecords = (models ?? []).filter(isRecord);
  const logins: LocalItem[] = [];
  if (modelRecords.some((model) => adapterOf(model) === 'codex-cli')) {
    logins.push({ item: { kind: 'login', id: 'codex' }, label: 'Codex (ChatGPT)', hint: 'codex' });
  }
  for (const model of modelRecords) {
    const id = text(model.id);
    if (id && adapterOf(model) === 'claude-cli') {
      logins.push({ item: { kind: 'login', id: `claude:${id}` }, label: `Claude · ${text(model.displayName) ?? text(model.name) ?? id}`, hint: 'claude' });
    }
  }
  const agentRecords = (flows ?? []).filter(isRecord).filter((flow) => !flow.personaOwnership);
  const modelNames = shownNames(modelRecords);
  const agentNames = shownNames(agentRecords);
  return {
    models: modelRecords.flatMap((model) => {
      const id = text(model.id);
      if (!id) return [];
      return [{ item: { kind: 'model' as const, id }, label: modelNames.get(id)!, hint: adapterOf(model) }];
    }),
    agents: agentRecords.flatMap((flow) => {
      const id = text(flow.id);
      return id ? [{ item: { kind: 'flow' as const, id }, label: agentNames.get(id)! }] : [];
    }),
    personas: (personas ?? []).filter(isRecord).flatMap((persona) => {
      const id = text(persona.id);
      return id && persona.provisioningState !== 'pending' ? [{ item: { kind: 'persona' as const, id }, label: text(persona.name) ?? id }] : [];
    }),
    tools: (servers ?? []).filter(isRecord).flatMap((server) => {
      const name = text(server.name);
      return name ? [{ item: { kind: 'mcp-server' as const, id: name }, label: namedInWords({ ...server, name } as NamedApp).shownName || name }] : [];
    }),
    logins,
    settings: (settings ?? []).map((key) => ({ item: { kind: 'setting' as const, id: key }, label: key, labelKey: SETTING_LABELS[key] })),
    hasAntigravity: modelRecords.some((model) => adapterOf(model) === 'antigravity-cli'),
    failed,
  };
}

/** What this computer has, once `enabled`; null until it is read. */
export function useLocalItems(enabled = true): LocalItems | null {
  const [items, setItems] = useState<LocalItems | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    void loadLocalItems().then((loaded) => { if (current) setItems(loaded); });
    return () => { current = false; };
  }, [enabled]);
  return items;
}

export const sameItem = (a: FleetCopyItem, b: FleetCopyItem) => a.kind === b.kind && a.id === b.id;
