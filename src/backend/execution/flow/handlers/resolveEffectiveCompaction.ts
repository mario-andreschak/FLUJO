/**
 * Resolve the person's settings for folding a Process node's history into its
 * turn checkpoint (#248, #1877).
 *
 *   enabled          : on unless the node is explicitly `compactionMode:'off'`.
 *   keepTokens       : node `compactionKeepTokens` → global `compactionKeepTokens`;
 *                      unset keeps the checkpoint's own share of recent history.
 *   threshold        : per-model `compactionThreshold` (absolute prompt tokens).
 *   thresholdPercent : per-model, then global `compactionThresholdPercent` (1–100).
 *
 * Saved settings may still carry keys older versions read (such as
 * `compactionBufferTokens`); they are ignored.
 */

export interface EffectiveCompaction {
  enabled: boolean;
  /** Tokens of the newest history to keep word for word after a fold, when the person set it. */
  keepTokens?: number;
  /** Absolute per-model prompt-token threshold override, if any. */
  threshold?: number;
  /** Percentage-based threshold (0-100) for more precise control. */
  thresholdPercent?: number;
}

export interface CompactionGlobalSettings {
  compactionKeepTokens?: number;
  compactionThresholdPercent?: number;
}

export interface CompactionNodeSettings {
  compactionMode?: 'auto' | 'off';
  compactionKeepTokens?: number;
}

export interface CompactionModelSettings {
  compactionThreshold?: number;
  compactionThresholdPercent?: number;
}

function posInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : undefined;
}

function posPercent(value: unknown): number | undefined {
  const n = posInt(value);
  return n !== undefined && n <= 100 ? n : undefined;
}

export function resolveEffectiveCompaction(
  node?: CompactionNodeSettings,
  model?: CompactionModelSettings,
  global?: CompactionGlobalSettings,
): EffectiveCompaction {
  return {
    enabled: node?.compactionMode !== 'off',
    keepTokens: posInt(node?.compactionKeepTokens) ?? posInt(global?.compactionKeepTokens),
    threshold: posInt(model?.compactionThreshold),
    thresholdPercent: posPercent(model?.compactionThresholdPercent) ?? posPercent(global?.compactionThresholdPercent),
  };
}
