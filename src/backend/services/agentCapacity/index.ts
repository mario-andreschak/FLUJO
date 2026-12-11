import { createLogger } from '@/utils/logger';
import { loadItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { DEFAULT_WORKSPACE, runWithWorkspace } from '@/utils/workspace';
import {
  AGENT_CAPACITY_FIELDS,
  applyAgentCapacityPatch,
  automaticAgentCapacity,
  effectiveAgentCapacity,
  type AgentCapacityPatch,
  type AgentCapacitySettings,
  type EffectiveAgentCapacity,
} from '@/shared/agentCapacity';
import { WORKFLOW_SIZE_GUIDES, type WorkflowSizeGuide } from '@/shared/types/workflow';
import { machineFacts, savedAgentCapacitySettings, setAgentCapacitySettings } from '@/backend/execution/flow/agentCapacityNow';

/**
 * The saved capacity choices from Settings (#1706). They hold for the whole
 * FLUJO process, so they live in the default workspace whatever workspace the
 * person is in when they change them.
 */

const log = createLogger('backend/services/agentCapacity');

function onlyKnownFields(stored: unknown): AgentCapacitySettings {
  const settings: AgentCapacitySettings = {};
  if (!stored || typeof stored !== 'object') return settings;
  for (const field of AGENT_CAPACITY_FIELDS) {
    const value = (stored as Record<string, unknown>)[field];
    if (typeof value === 'number' && Number.isSafeInteger(value)) settings[field] = value;
  }
  const size = (stored as Record<string, unknown>).workflowSize;
  if (WORKFLOW_SIZE_GUIDES.includes(size as WorkflowSizeGuide)) settings.workflowSize = size as WorkflowSizeGuide;
  return settings;
}

export async function loadAgentCapacitySettings(): Promise<AgentCapacitySettings> {
  try {
    const stored = await runWithWorkspace(DEFAULT_WORKSPACE, () => loadItem<unknown>(StorageKey.AGENT_CAPACITY_SETTINGS, {}));
    const settings = onlyKnownFields(stored);
    setAgentCapacitySettings(settings);
    return settings;
  } catch (error) {
    // A broken file keeps the last good numbers in effect (automatic at first).
    log.warn('Could not read the capacity settings; keeping the numbers in effect', error);
    return savedAgentCapacitySettings();
  }
}

export async function updateAgentCapacitySettings(patch: AgentCapacityPatch): Promise<AgentCapacitySettings> {
  const current = await loadAgentCapacitySettings();
  const next = applyAgentCapacityPatch(current, patch);
  await runWithWorkspace(DEFAULT_WORKSPACE, () => saveItem(StorageKey.AGENT_CAPACITY_SETTINGS, next));
  setAgentCapacitySettings(next);
  return next;
}

export interface AgentCapacityView {
  saved: AgentCapacitySettings;
  automatic: ReturnType<typeof automaticAgentCapacity>;
  effective: EffectiveAgentCapacity;
}

export function agentCapacityView(saved: AgentCapacitySettings): AgentCapacityView {
  const facts = machineFacts();
  return { saved, automatic: automaticAgentCapacity(facts), effective: effectiveAgentCapacity(saved, facts) };
}
