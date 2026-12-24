import type { McpbUserConfigField, McpbUserConfigValue } from '@/shared/types/mcp/mcpb';

export type BundleValue = string | boolean;
export type BundleValues = Record<string, BundleValue>;

function startsWith(field: McpbUserConfigField): BundleValue {
  if (field.sensitive) return '';
  const value = field.savedValue ?? field.default;
  if (field.type === 'boolean') return value === true;
  return Array.isArray(value) ? value.join('\n') : String(value ?? '');
}

export const firstValues = (fields: readonly McpbUserConfigField[]): BundleValues =>
  Object.fromEntries(fields.map(field => [field.key, startsWith(field)]));

export const valuesToSend = (fields: readonly McpbUserConfigField[], values: BundleValues): Record<string, McpbUserConfigValue> =>
  Object.fromEntries(fields.map(({ key }) => [key, values[key] ?? '']));
