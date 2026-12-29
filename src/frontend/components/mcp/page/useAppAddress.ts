import { useMemo } from 'react';
import { usePageAddress, type AddressChanges } from '@/frontend/hooks/usePageAddress';
import { useFragmentOf } from '@/frontend/hooks/useSearchOf';

/** What a link or the way to add an app opens in the sheet. */
const ADD_PAGES = ['menu', 'ai', 'myself'] as const;
export type AddPage = typeof ADD_PAGES[number];

export interface ToolToTry {
  name: string;
  arguments: Record<string, unknown>;
}

const NO_TOOL = { appUri: null, appToken: null, tool: null, args: null };
const NO_APP = { ...NO_TOOL, server: null, app: null };

function argumentsIn(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * What is open stands in the address: `?server=<name>` an app, `&tool=<name>&args=<json>` one of its tools ready to try
 * (from a chat behind the `#`, because arguments can be longer than an address a server takes),
 * `?add=…` a way to add one above it. Back closes the upper one.
 */
export function useAppAddress() {
  const { params, hrefOf, open, exchange, close, replace } = usePageAddress('/mcp');
  const openName = params.get('server') ?? params.get('app') ?? undefined;
  const add = params.get('add');
  const go = (changes: AddressChanges) => (openName !== undefined || add !== null ? exchange : open)(changes);
  const onlyApp = (name: string) => ({ ...NO_APP, server: name, add: null });
  const toolName = params.get('tool');
  const fragment = useFragmentOf('/mcp');
  const toolArguments = params.get('args') ?? fragment.get('args');
  const tool = useMemo<ToolToTry | undefined>(
    () => toolName ? { name: toolName, arguments: argumentsIn(toolArguments) } : undefined,
    [toolName, toolArguments],
  );
  return {
    openName,
    tool,
    addPage: add === null ? undefined : ADD_PAGES.find(page => page === add) ?? 'menu',
    hrefOfApp: (name: string) => hrefOf(onlyApp(name)),
    openApp: (name: string) => go(onlyApp(name)),
    followApp: (name: string) => exchange({ server: name, app: null }),
    openTool: (name: string, wanted: string | undefined) => go({ ...NO_APP, server: name, tool: wanted ?? null }),
    add: (page: AddPage = 'menu') => open({ add: page }),
    close: () => close({ ...NO_APP, add: null }),
    /** What was open is gone. The list stays where it stands, and no step leads to it again. */
    leave: () => replace({ ...NO_APP, add: null }),
    closeAdd: () => close({ add: null }),
  };
}
