// A new name changes nothing about a running app: inside FLUJO its connection keeps the name it began with, and is found under every later one.
import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';

interface AppName { workspace: string; name: string; connection: string }

declare global {
  var __flujo_mcp_app_names: AppName[] | undefined;
}

const namesIn = (workspace: string) => (global.__flujo_mcp_app_names ??= []).filter(entry => entry.workspace === workspace);

/** The name by which the connection of an app is kept, whatever the app is called now. */
export const connectionName = (name: string, workspace = getCurrentWorkspace()): string =>
  namesIn(workspace).find(entry => entry.name === name)?.connection ?? name;

export const isSameApp = (one: string, other: string): boolean => connectionName(one) === connectionName(other);

/** For what is kept about a running app under its name. */
export const connectionCacheKey = (name: string, ...parts: string[]): string => workspaceCacheKey(connectionName(name), ...parts);

/** Every later name of the app whose connection began as `connection`, the newest last. */
export const laterNames = (connection: string, workspace = getCurrentWorkspace()): string[] =>
  namesIn(workspace).filter(entry => entry.connection === connection).map(({ name }) => name);

/** What the app is called now that was called `name` when its connection began or later. */
export const newestName = (name: string, workspace = getCurrentWorkspace()): string =>
  laterNames(connectionName(name, workspace), workspace).at(-1) ?? name;

export function connectionGoesOnAs(from: string, to: string): void {
  const connection = connectionName(from);
  forgetName(to);
  global.__flujo_mcp_app_names!.push({ workspace: getCurrentWorkspace(), name: to, connection });
}

export function forgetName(name: string): void {
  const workspace = getCurrentWorkspace();
  global.__flujo_mcp_app_names = (global.__flujo_mcp_app_names ?? []).filter(entry => entry.workspace !== workspace || entry.name !== name);
}

/** A map by the name of an app that finds the same entry under every name the app had since it was started. */
export class ByApp<Value> extends Map<string, Value> {
  get(name: string): Value | undefined { return super.get(connectionName(name)); }
  has(name: string): boolean { return super.has(connectionName(name)); }
  set(name: string, value: Value): this { return super.set(connectionName(name), value); }
  delete(name: string): boolean { return super.delete(connectionName(name)); }
}
