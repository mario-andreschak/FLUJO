'use client';

import { MCPServerConfig } from '@/shared/types/mcp/mcp';

export interface ParseMessage {
  type: 'success' | 'error' | 'warning';
  text: string;
}

/**
 * Result of parsing configuration from a repository
 */
export interface ConfigParseResult {
  detected: boolean;
  language?: 'typescript' | 'python' | 'java' | 'kotlin' | 'unknown';
  installCommand?: string;
  buildCommand?: string;
  runCommand?: string;
  args?: string[];
  env?: Record<string, string>;
  message?: ParseMessage;
  config?: Partial<MCPServerConfig>;
  /** True when the config came from an explicit config block in the README */
  foundExplicitConfig?: boolean;
}

/**
 * Options for parsing configuration
 */
export interface ConfigParseOptions {
  repoPath: string;
  repoName: string;
  owner?: string;
}

/**
 * File existence check result
 */
export interface FileExistsResult {
  exists: boolean;
  content?: string;
}
