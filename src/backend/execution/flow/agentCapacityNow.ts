import os from 'node:os';
import {
  effectiveAgentCapacity,
  type AgentCapacitySettings,
  type EffectiveAgentCapacity,
  type MachineFacts,
} from '@/shared/agentCapacity';

/**
 * The capacity numbers in effect right now, read synchronously by run
 * admission, live views and the helper waiting line (#1706). The saved
 * Settings choices are loaded by `src/backend/services/agentCapacity` at
 * startup and after every save; this module holds no storage of its own so the
 * admission code can read it without an import cycle.
 */

const runtime = globalThis as typeof globalThis & { __flujoAgentCapacitySettings?: AgentCapacitySettings };

export function machineFacts(): MachineFacts {
  let totalMemoryBytes = os.totalmem();
  const constrained = typeof process.constrainedMemory === 'function' ? process.constrainedMemory() : 0;
  if (Number.isFinite(constrained) && constrained > 0 && constrained < totalMemoryBytes) totalMemoryBytes = constrained;
  return { totalMemoryBytes, processors: os.availableParallelism?.() ?? os.cpus().length };
}

export function agentCapacityNow(): EffectiveAgentCapacity {
  return effectiveAgentCapacity(runtime.__flujoAgentCapacitySettings ?? {}, machineFacts());
}

export function savedAgentCapacitySettings(): AgentCapacitySettings {
  return { ...(runtime.__flujoAgentCapacitySettings ?? {}) };
}

/** Called by the settings service after it loads or saves the choices. */
export function setAgentCapacitySettings(settings: AgentCapacitySettings): void {
  runtime.__flujoAgentCapacitySettings = { ...settings };
}
