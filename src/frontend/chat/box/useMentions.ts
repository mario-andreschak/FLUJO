import { useEffect, useState } from 'react';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { magicLinkPath, type MagicLinkKind } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { wordsForAddress } from '../store';
import { useChatActions } from '../store/react';
import { isFound } from './options';

export interface Mentionable {
  kind: 'agent' | 'app' | 'file' | 'chat';
  id: string;
  name: string;
  note?: string;
  /** What the message says instead of the name. */
  words: string;
}

const shownPerKind = 6;

const linkTo = (kind: MagicLinkKind, name: string, id: string) =>
  wordsForAddress(name, withWorkspaceUrl(magicLinkPath({ kind, id })));

async function readAgentsAndApps(): Promise<Mentionable[]> {
  const [flows, personas, servers] = await Promise.all([
    flowService.loadFlows(),
    personasService.list().catch(() => []),
    mcpService.loadServerConfigs(),
  ]);
  return [
    ...flows.map(({ id, name, description }): Mentionable => ({
      kind: 'agent', id: `agent:${id}`, name, note: description, words: linkTo('flow', name, id),
    })),
    ...personas.map(({ id, name }): Mentionable => ({
      kind: 'agent', id: `memory:${id}`, name,
      words: wordsForAddress(name, withWorkspaceUrl(`/personas/${encodeURIComponent(id)}`)),
    })),
    ...(Array.isArray(servers) ? servers : []).map(({ name }): Mentionable => ({
      kind: 'app', id: name, name, words: linkTo('mcp-server', name, name),
    })),
  ];
}

function pathIn(folder: string, path: string): string {
  const inside = path.startsWith(folder) ? path.slice(folder.length).replace(/^[\\/]+/, '') : path;
  return inside.replaceAll('\\', '/');
}

async function findFiles(query: string, folder: string): Promise<Mentionable[]> {
  const address = new URLSearchParams({ q: query, roots: JSON.stringify([folder]) });
  const response = await fetch(`/api/reference-search/files?${address}`);
  if (!response.ok) return [];
  const { items } = await response.json() as { items: Array<{ path: string; isDirectory: boolean }> };
  return items.map(({ path, isDirectory }) => {
    const name = `${pathIn(folder, path)}${isDirectory ? '/' : ''}`;
    return { kind: 'file', id: path, name, words: `\`${name}\`` };
  });
}

/** Files, chats, agents and apps with this name. What was found last stays until there is something new. */
export function useMentions(query: string | undefined, folder: string | undefined) {
  const { findChats } = useChatActions();
  const isOpen = query !== undefined;
  const asked = useDebouncedValue(query?.trim(), 120);
  const [known, setKnown] = useState<Mentionable[]>();
  const [found, setFound] = useState<{ query: string; items: Mentionable[] }>();

  useEffect(() => {
    if (!isOpen) return undefined;
    let isOver = false;
    readAgentsAndApps().then(items => { if (!isOver) setKnown(items); }, () => { if (!isOver) setKnown([]); });
    return () => { isOver = true; };
  }, [isOpen]);

  useEffect(() => {
    if (asked === undefined) return undefined;
    let isOver = false;
    const files = asked && folder ? findFiles(asked, folder).catch(() => []) : [];
    const chats = findChats(asked).then(rows => rows.map(({ id, title }): Mentionable => ({
      kind: 'chat', id, name: title, words: linkTo('conversation', title, id),
    })), () => []);
    void Promise.all([files, chats]).then(([byPath, byTitle]) => {
      if (!isOver) setFound({ query: asked, items: [...byPath, ...byTitle.slice(0, shownPerKind)] });
    });
    return () => { isOver = true; };
  }, [asked, folder, findChats]);

  if (!isOpen) return { items: [], isSearching: false };
  const near = (known ?? []).filter(({ name, note }) => isFound(query, name, note));
  const ofKind = (kind: Mentionable['kind']) => near.filter(item => item.kind === kind).slice(0, shownPerKind);
  const isUpToDate = found?.query === query.trim();
  const others = (found?.items ?? []).filter(({ name }) => isUpToDate || isFound(query, name));
  return { items: [...ofKind('agent'), ...ofKind('app'), ...others], isSearching: known === undefined || !isUpToDate };
}
