import { useMemo, useRef } from 'react';
import { useSearchParams } from 'next/navigation';

/** What a link or the way to add an app opens in the sheet. */
export const ADD_PAGES = ['menu', 'ai', 'myself'] as const;
export type AddPage = typeof ADD_PAGES[number];

export interface ToolToTry {
  name: string;
  arguments: Record<string, unknown>;
}

const NOTHING_OPEN = { server: null, app: null, appUri: null, appToken: null, tool: null, args: null, add: null };

function argumentsIn(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

/**
 * What is open stands in the address: `?server=<name>` an app, `&tool=<name>&args=<json>` one of its tools ready to try,
 * `?add=…` a way to add one. Back closes it.
 */
export function useAppAddress() {
  const params = useSearchParams();
  const isOurs = useRef(false);
  const hrefOf = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries({ ...NOTHING_OPEN, ...changes })) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `/mcp${query ? `?${query}` : ''}`;
  };
  const openName = params.get('server') ?? params.get('app') ?? undefined;
  const add = params.get('add');
  const go = (address: string) => {
    if (openName !== undefined || add !== null) window.history.replaceState(null, '', address);
    else {
      isOurs.current = true;
      window.history.pushState(null, '', address);
    }
  };
  const toolName = params.get('tool');
  const toolArguments = params.get('args');
  const tool = useMemo<ToolToTry | undefined>(
    () => toolName ? { name: toolName, arguments: argumentsIn(toolArguments) } : undefined,
    [toolName, toolArguments],
  );
  return {
    openName,
    tool,
    addPage: add === null ? undefined : ADD_PAGES.find(page => page === add) ?? 'menu',
    hrefOfApp: (name: string) => hrefOf({ server: name }),
    openApp: (name: string) => go(hrefOf({ server: name })),
    openTool: (name: string, wanted: string | undefined) => go(hrefOf({ server: name, tool: wanted ?? null })),
    add: (page: AddPage = 'menu') => go(hrefOf({ add: page })),
    close: () => {
      if (isOurs.current) {
        isOurs.current = false;
        window.history.back();
      } else window.history.replaceState(null, '', hrefOf({}));
    },
  };
}
