import { createStore } from 'zustand/vanilla';
import type { MCPServerConfig } from '@/shared/types/mcp';

/** The apps as they were read last in this window, whoever read them. */
export const knownApps = createStore<{ apps: readonly MCPServerConfig[] }>(() => ({ apps: [] }));
