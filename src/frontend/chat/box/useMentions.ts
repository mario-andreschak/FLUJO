import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { magicLinkPath, type MagicLinkKind } from '@/frontend/utils/magicLink';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { ReferenceFileMatches } from '@/shared/types/referenceSearch';
import { wordsForAddress } from '../store';
import { useChatActions } from '../store/react';
import { isFound } from './options';
import type { Search } from './writing';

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
    flowService.loadFlows().catch(() => []),
    personasService.list().catch(() => []),
    mcpService.loadServerConfigs().catch(() => []),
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

/** Says what it finds, the best so far, until it is through or `signal` breaks it off. */
type Look = (query: string, onFound: (items: Mentionable[]) => void, signal: AbortSignal) => Promise<void>;

const filesIn = (folder: string | undefined): Look => async (query, onFound, signal) => {
  if (!query || !folder) return;
  const address = new URLSearchParams({ q: query, roots: JSON.stringify([folder]) });
  const response = await fetch(`/api/reference-search/files?${address}`, { signal });
  if (!response.ok) return;
  await readJsonEventStream<ReferenceFileMatches>(response, ({ items }) => onFound(items.map(({ path, isDirectory }) => {
    const name = `${pathIn(folder, path)}${isDirectory ? '/' : ''}`;
    return { kind: 'file', id: path, name, words: `\`${name}\`` };
  })));
};

interface Found {
  query: string;
  items: Mentionable[];
  isThrough: boolean;
}

/** What was found last stays until there is something new. */
function useFound(query: string | undefined, look: Look): Found | undefined {
  const [found, setFound] = useState<Found>();
  useEffect(() => {
    if (query === undefined) return undefined;
    const leaving = new AbortController();
    let items: Mentionable[] = [];
    const show = (isThrough: boolean) => { if (!leaving.signal.aborted) setFound({ query, items, isThrough }); };
    void look(query, next => {
      items = next;
      if (items.length) show(false);
    }, leaving.signal).catch(() => undefined).then(() => show(true));
    return () => leaving.abort();
  }, [query, look]);
  return found;
}

const nothing: { items: Mentionable[]; isSearching: boolean } = { items: [], isSearching: false };

/**
 * Files, chats, agents and apps with this name. Where nothing has it, the "@" is no name: writing on behind it does not
 * search again.
 */
export function useMentions(search: Search | undefined, folder: string | undefined) {
  const { findChats } = useChatActions();
  const [noName, setNoName] = useState<Search & { folder?: string }>();
  const [known, setKnown] = useState<Mentionable[]>();
  const isNoName = search !== undefined && noName !== undefined && noName.folder === folder
    && noName.start === search.start && search.query.startsWith(noName.query);
  const query = isNoName ? undefined : search?.query;
  const isOpen = query !== undefined;
  const asked = useDebouncedValue(query?.trim(), 120);

  useEffect(() => {
    if (!isOpen) return undefined;
    let isOver = false;
    void readAgentsAndApps().then(items => { if (!isOver) setKnown(items); });
    return () => { isOver = true; };
  }, [isOpen]);

  const lookForFiles = useMemo(() => filesIn(folder), [folder]);
  const lookForChats = useCallback<Look>(async (title, onFound) => {
    const rows = await findChats(title);
    onFound(rows.slice(0, shownPerKind).map(row => ({
      kind: 'chat', id: row.id, name: row.title, words: linkTo('conversation', row.title, row.id),
    })));
  }, [findChats]);
  const found = [useFound(asked, lookForFiles), useFound(asked, lookForChats)];

  if (!search || !isOpen) return nothing;
  const near = (known ?? []).filter(({ name, note }) => isFound(query, name, note));
  const ofKind = (kind: Mentionable['kind']) => near.filter(item => item.kind === kind).slice(0, shownPerKind);
  const isAsked = (one: Found | undefined) => one?.query === query.trim();
  const others = found.flatMap(one => one?.items.filter(({ name }) => isAsked(one) || isFound(query, name)) ?? []);
  const items = [...ofKind('agent'), ...ofKind('app'), ...others];
  const isSearching = known === undefined || !found.every(one => isAsked(one) && one?.isThrough);
  if (query.trim() && !items.length && !isSearching) setNoName({ ...search, folder });
  return { items, isSearching };
}
