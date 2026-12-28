import { sharedValuesMissingIn, type SharedValues } from '@/backend/utils/resolveGlobalVars';
import type { MCPServerConfig, MCPStdioConfig, MCPStreamableConfig } from '@/shared/types/mcp';
import { StorageKey } from '@/shared/types/storage';
import { missingRequiredValues, plainMcpValues } from '@/utils/mcp/values';
import { loadItem } from '@/utils/storage/backend';

const withoutEmpty = (values: SharedValues): SharedValues => {
  const plain = plainMcpValues(values);
  return Object.fromEntries(Object.entries(values).filter(([name]) => plain[name]?.trim())) as SharedValues;
};

/** What the app needs and nobody has entered yet: values of its own, and values apps share. */
export async function valuesAppWaitsFor(config: MCPServerConfig, sharedValues?: SharedValues): Promise<string[]> {
  const shared = withoutEmpty(sharedValues ?? await loadItem<SharedValues>(StorageKey.GLOBAL_ENV_VARS, {}));
  const { env, headers, args = [] } = config as Pick<MCPStreamableConfig, 'env' | 'headers'> & Pick<MCPStdioConfig, 'args'>;
  const given = [...args, ...[env, headers].flatMap((values) => Object.values(plainMcpValues(values)))].filter(Boolean);
  const missing = await Promise.all(given.map((value) => sharedValuesMissingIn(value, shared)));
  return [...new Set([...missingRequiredValues(config), ...missing.flat()])];
}
