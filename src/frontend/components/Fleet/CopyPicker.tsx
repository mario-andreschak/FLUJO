'use client';

import React, { useEffect, useState } from 'react';
import { Alert, Box, Button, Checkbox, CircularProgress, FormControlLabel, Stack, Switch, Typography } from '@mui/material';
import LoginRounded from '@mui/icons-material/LoginRounded';
import { distinctNames } from '@/utils/shared/distinctNames';
import type { FleetCopyItem, FleetCopyItemKind } from '@/shared/types/fleet';
import { isModelAdapter, isModelProvider, resolveModelAdapter, type ModelAdapter } from '@/shared/types/model/provider';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import { FLEET_API } from './api';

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

/** The settings `copyRules.ts` allows to copy, in plain words. */
const SETTING_LABELS: Record<string, TranslationKey> = {
  theme: 'fleet.copy.setting.theme',
  theme_style: 'fleet.copy.setting.theme_style',
  living_world_enabled: 'fleet.copy.setting.living_world_enabled',
  speech_settings: 'fleet.copy.setting.speech_settings',
  mcp_auto_install_settings: 'fleet.copy.setting.mcp_auto_install_settings',
  mcp_quality_settings: 'fleet.copy.setting.mcp_quality_settings',
  run_resource_settings: 'fleet.copy.setting.run_resource_settings',
  memory_settings: 'fleet.copy.setting.memory_settings',
  subflow_task_settings: 'fleet.copy.setting.subflow_task_settings',
  agent_capacity_settings: 'fleet.copy.setting.agent_capacity_settings',
  mcp_remote_task_settings: 'fleet.copy.setting.mcp_remote_task_settings',
  kv_store_settings: 'fleet.copy.setting.kv_store_settings',
};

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
 * This FLUJO's models, agents, Personas, tool servers, logins and settings, as things that can be copied to another machine.
 * Antigravity models are listed (their settings copy); their Google sign-in never does, so it is not offered as a
 * login. Settings are the ones the server allows to copy that have a value here.
 */
export async function loadLocalItems(): Promise<LocalItems> {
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
      return name ? [{ item: { kind: 'mcp-server' as const, id: name }, label: text(server.shownName) ?? name }] : [];
    }),
    logins,
    settings: (settings ?? []).map((key) => ({ item: { kind: 'setting' as const, id: key }, label: key, labelKey: SETTING_LABELS[key] })),
    hasAntigravity: modelRecords.some((model) => adapterOf(model) === 'antigravity-cli'),
    failed,
  };
}

/** Loads this FLUJO's items once the picker is shown. */
export function useLocalItems(enabled: boolean): { items: LocalItems | null; loading: boolean } {
  const [items, setItems] = useState<LocalItems | null>(null);
  useEffect(() => {
    if (!enabled) return undefined;
    let current = true;
    void loadLocalItems().then((loaded) => { if (current) setItems(loaded); });
    return () => { current = false; };
  }, [enabled]);
  return { items, loading: enabled && !items };
}

export const sameItem = (a: FleetCopyItem, b: FleetCopyItem) => a.kind === b.kind && a.id === b.id;

const SECTIONS: Array<{ key: 'models' | 'agents' | 'personas' | 'tools' | 'logins' | 'settings'; title: TranslationKey; kind: FleetCopyItemKind }> = [
  { key: 'models', title: 'fleet.copy.models', kind: 'model' },
  { key: 'agents', title: 'fleet.copy.agents', kind: 'flow' },
  { key: 'personas', title: 'fleet.copy.personas', kind: 'persona' },
  { key: 'tools', title: 'fleet.copy.tools', kind: 'mcp-server' },
  { key: 'logins', title: 'fleet.copy.logins', kind: 'login' },
  { key: 'settings', title: 'fleet.copy.settings', kind: 'setting' },
];

export interface CopyPickerProps {
  items: LocalItems | null;
  loading: boolean;
  value: FleetCopyItem[];
  onChange: (value: FleetCopyItem[]) => void;
  withSecrets: boolean;
  onWithSecretsChange: (value: boolean) => void;
  withMemories: boolean;
  onWithMemoriesChange: (value: boolean) => void;
  /** The machine the copy goes to, so an Antigravity sign-in (never copied) can be done there instead. */
  signInThere?: { name: string; open: () => void; busy?: boolean };
}

/** Choose what to copy: AI models, agents, agents with memory, tool servers, logins and settings, each list with "Select all". */
export default function CopyPicker({
  items, loading, value, onChange, withSecrets, onWithSecretsChange, withMemories, onWithMemoriesChange, signInThere,
}: CopyPickerProps) {
  const { t } = useI18n();
  if (loading || !items) {
    return (
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', py: 2 }} role="status">
        <CircularProgress size={18} />
        <Typography variant="body2" color="text.secondary">{t('fleet.copy.loading')}</Typography>
      </Stack>
    );
  }
  const toggle = (item: FleetCopyItem, on: boolean) => {
    onChange(on ? [...value.filter((entry) => !sameItem(entry, item)), item] : value.filter((entry) => !sameItem(entry, item)));
    if (on && item.kind === 'login' && !withSecrets) onWithSecretsChange(true);
  };
  return (
    <Stack spacing={2}>
      {items.failed.length > 0 && (
        <Alert severity="warning" variant="outlined">{t('fleet.copy.someListsFailed')}</Alert>
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 2 }}>
        {SECTIONS.map((section) => {
          const list = items[section.key];
          const chosen = list.filter((entry) => value.some((item) => sameItem(item, entry.item)));
          const all = list.length > 0 && chosen.length === list.length;
          return (
            <Box key={section.key} role="group" aria-label={t(section.title)} sx={{ border: 1, borderColor: 'divider', borderRadius: 2.5, p: 1.5, minWidth: 0 }}>
              <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 0.5 }}>
                <Typography variant="subtitle2" sx={{ fontWeight: 750 }}>{t(section.title)}</Typography>
                {list.length > 1 && (
                  <Button size="small" onClick={() => onChange(all
                    ? value.filter((item) => !list.some((entry) => sameItem(entry.item, item)))
                    : [...value.filter((item) => !list.some((entry) => sameItem(entry.item, item))), ...list.map((entry) => entry.item)])}
                  >
                    {all ? t('fleet.copy.selectNone') : t('fleet.copy.selectAll')}
                  </Button>
                )}
              </Stack>
              {list.length === 0 && !(section.key === 'logins' && items.hasAntigravity) && <Typography variant="body2" color="text.secondary">{t('fleet.copy.nothingHere')}</Typography>}
              <Stack sx={{ maxHeight: 180, overflow: 'auto' }}>
                {list.map((entry) => (
                  <FormControlLabel
                    key={`${entry.item.kind}:${entry.item.id}`}
                    control={<Checkbox size="small" checked={value.some((item) => sameItem(item, entry.item))} onChange={(event) => toggle(entry.item, event.target.checked)} />}
                    label={<Typography variant="body2" noWrap title={itemLabel(entry, t)}>{itemLabel(entry, t)}</Typography>}
                    sx={{ mr: 0, minWidth: 0, '& .MuiFormControlLabel-label': { minWidth: 0 } }}
                  />
                ))}
              </Stack>
              {section.key === 'personas' && list.length > 0 && (
                <>
                  <FormControlLabel
                    control={<Switch size="small" checked={withMemories} onChange={(event) => onWithMemoriesChange(event.target.checked)} />}
                    label={<Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.copy.withMemories')}</Typography>}
                    sx={{ mt: 0.5, ml: '-4px' }}
                  />
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>{t('fleet.copy.personaStays')}</Typography>
                </>
              )}
              {section.key === 'settings' && list.length > 0 && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{t('fleet.copy.settingsNote')}</Typography>
              )}
              {section.key === 'logins' && items.logins.some((entry) => entry.hint === 'claude') && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{t('fleet.copy.claudeNote')}</Typography>
              )}
              {section.key === 'logins' && items.logins.some((entry) => entry.hint === 'codex') && (
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>{t('fleet.copy.codexNote')}</Typography>
              )}
              {section.key === 'logins' && items.hasAntigravity && (
                <Box data-testid="fleet-copy-antigravity" sx={{ mt: 0.75, p: 1, borderRadius: 2, border: 1, borderColor: 'info.main', borderStyle: 'dashed' }}>
                  <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                    <Checkbox size="small" disabled checked={false} slotProps={{ input: { 'aria-label': t('fleet.copy.antigravityLogin') } }} sx={{ p: 0.25 }} />
                    <Typography variant="body2" sx={{ fontWeight: 650, flex: 1, minWidth: 0 }} noWrap>{t('fleet.copy.antigravityLogin')}</Typography>
                  </Stack>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>{t('fleet.copy.antigravityNote')}</Typography>
                  {signInThere && (
                    <Button size="small" onClick={signInThere.open} disabled={signInThere.busy} startIcon={<LoginRounded fontSize="small" />} sx={{ mt: 0.5, textTransform: 'none', fontWeight: 700, px: 0.5 }}>
                      {t('fleet.copy.signInThere', { name: signInThere.name })}
                    </Button>
                  )}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <FormControlLabel
        control={<Switch checked={withSecrets} onChange={(event) => onWithSecretsChange(event.target.checked)} />}
        label={(
          <Box>
            <Typography variant="body2" sx={{ fontWeight: 650 }}>{t('fleet.copy.withSecrets')}</Typography>
            <Typography variant="caption" color="text.secondary">{t('fleet.copy.withSecretsHelp')}</Typography>
          </Box>
        )}
      />
    </Stack>
  );
}
