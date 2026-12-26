import type { FleetTransferItem } from '@/shared/types/fleet';
import { StorageKey } from '@/shared/types/storage';

/** What may be copied between machines and what the person is told about it (#1887). */

/** Plain settings without secrets that may be copied, by storage key. */
export const COPYABLE_SETTINGS: readonly StorageKey[] = [
  StorageKey.THEME, StorageKey.LIVING_WORLD_ENABLED, StorageKey.SPEECH_SETTINGS,
  StorageKey.MCP_AUTO_INSTALL_SETTINGS, StorageKey.RUN_RESOURCE_SETTINGS,
  StorageKey.MEMORY_SETTINGS, StorageKey.SUBFLOW_TASK_SETTINGS, StorageKey.AGENT_CAPACITY_SETTINGS,
  StorageKey.MCP_REMOTE_TASK_SETTINGS, StorageKey.KV_STORE_SETTINGS,
];

/** Settings FLUJO up to 3.51 offers to copy and this version has no use for: taken without an error. */
export const RETIRED_SETTINGS: readonly string[] = ['experimental_settings', 'theme_style', 'mcp_quality_settings'];

export const CLAUDE_LOGIN = {
  notice: 'This is your own Claude subscription (the token from "claude setup-token"). '
    + 'It is copied only between your own connected machines, and Claude Code runs unchanged on each of them.',
  note: { code: 'claude-login' },
} as const satisfies Pick<FleetTransferItem, 'notice' | 'note'>;
