import type { SharedValues } from '@/backend/utils/resolveGlobalVars';
import type { MCPServerConfig, MCPStdioConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { missingRequiredValues, plainMcpValues } from '@/utils/mcp/values';
import { loadItem } from '@/utils/storage/backend';
import { launchForm } from './launchForm';

const SHARED_VALUE = /\$\{global:([^}]+)\}/g;

const withoutEmpty = (values: SharedValues): SharedValues => {
  const plain = plainMcpValues(values);
  return Object.fromEntries(Object.entries(values).filter(([name]) => plain[name]?.trim())) as SharedValues;
};

/** What the app needs and nobody has entered yet: values of its own, and values apps share. */
export async function valuesAppWaitsFor(config: MCPServerConfig, sharedValues?: SharedValues): Promise<string[]> {
  const shared = withoutEmpty(sharedValues ?? await loadItem<SharedValues>(StorageKey.GLOBAL_ENV_VARS, {}));
  const { env, headers, args = [] } = await launchForm(config, shared) as Pick<MCPStreamableConfig, 'env' | 'headers'> & Pick<MCPStdioConfig, 'args'>;
  const received = [...args, ...[env, headers].flatMap((values) => Object.values(plainMcpValues(values)))].join('\n');
  return [...new Set([...missingRequiredValues(config), ...[...received.matchAll(SHARED_VALUE)].map(([, name]) => name)])];
}
