import type { ModelAdapter, ModelConfigurationCapabilities } from './provider';
import type { NormalizedModel } from './response';

/**
 * Narrows the settings a connection can have to what its own model list offers for one model.
 * Codex and Antigravity list the effort levels of every model and refuse any other level.
 */
export function withListedCapabilities(
  capabilities: ModelConfigurationCapabilities,
  adapter: ModelAdapter,
  listed: Pick<NormalizedModel, 'reasoningEfforts' | 'serviceTiers'> | undefined,
): ModelConfigurationCapabilities {
  if (!listed) return capabilities;
  if (adapter === 'codex-cli') {
    const efforts = capabilities.effortLevels?.filter((level) => listed.reasoningEfforts?.includes(level));
    return {
      ...capabilities,
      ...(efforts?.length ? { effortLevels: efforts } : {}),
      ...(listed.serviceTiers ? { priority: listed.serviceTiers.includes('priority') } : {}),
    };
  }
  if (adapter === 'antigravity-cli' && capabilities.effortLevels) {
    const offered = capabilities.effortLevels.filter((level) => listed.reasoningEfforts?.includes(level));
    const { effortLevels: _general, ...rest } = capabilities;
    return offered.length ? { ...rest, effortLevels: offered } : rest;
  }
  return capabilities;
}
