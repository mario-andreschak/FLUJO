import type { MCPServerConfig } from '@/shared/types/mcp';

export const app = (name: string, more: Record<string, unknown> = {}) => ({
  name, transport: 'stdio', command: 'npx', args: ['-y', name], env: {}, disabled: false, ...more,
}) as unknown as MCPServerConfig;
