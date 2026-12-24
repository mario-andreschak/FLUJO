import type { FleetKeptKind, MachineChangeKind, MachineChangeView } from '@/shared/types/fleet';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';

/** The settings `copyRules.ts` allows to copy, in plain words. */
export const SETTING_LABELS: Record<string, TranslationKey> = {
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

/** What the things kept in step are called in the list of changes. */
export const KEPT_AS: Record<FleetKeptKind, MachineChangeKind> = { model: 'model', 'mcp-server': 'app', flow: 'agent', setting: 'setting' };

export function settingName(key: string, t: Translator): string {
  return Object.hasOwn(SETTING_LABELS, key) ? t(SETTING_LABELS[key]) : key;
}

/** What a changed thing is called: AI model "Claude Opus", setting "Voice and speech". */
export function changedItem({ kind, name }: Pick<MachineChangeView, 'kind' | 'name'>, t: Translator): string {
  return t(`machineChange.item.${kind}`, { name: kind === 'setting' ? settingName(name, t) : name });
}
