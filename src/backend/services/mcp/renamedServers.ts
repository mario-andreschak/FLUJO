import { getCurrentWorkspace } from '@/utils/workspace';

declare global {
  var __flujo_renamed_mcp_servers: Map<string, string> | undefined;
}

const renamed = (): Map<string, string> => global.__flujo_renamed_mcp_servers ??= new Map();
const keyOf = (name: string): string => `${getCurrentWorkspace()}/${name}`;

export function rememberServerRename(from: string, to: string): void {
  renamed().delete(keyOf(to));
  renamed().set(keyOf(from), to);
}

/** A run that began before an app was renamed still calls it by its old name; this is the app it means. */
export async function currentServerName(asked: string, isSaved: (name: string) => Promise<boolean>): Promise<string> {
  let name = asked;
  while (renamed().has(keyOf(name)) && !await isSaved(name)) name = renamed().get(keyOf(name))!;
  return name;
}
