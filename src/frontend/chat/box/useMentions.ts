import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { magicLinkPath, type MagicLinkKind } from '@/frontend/utils/magicLink';
import { shownServerName } from '@/frontend/utils/shownServerName';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { AppPart, AppParts, ReferenceFileMatches } from '@/shared/types/referenceSearch';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { wordsForAddress } from '../store';
import { useChatActions } from '../store/react';
import { isFound } from '@/frontend/components/ui/options';
import type { Search } from './writing';

export interface Mentionable {
  kind: 'agent' | 'app' | AppPart['kind'] | 'variable' | 'file' | 'chat';
  id: string;
  name: string;
  note?: string;
  /** What the message says instead of the name. */
  words: string;
  /** The app it is, or is part of. An AI that is asked to use it must have it. */
  app?: { server: string; tool?: string };
}

const shownPerKind = 6;

const linkTo = (kind: MagicLinkKind, name: string, id: string) =>
  wordsForAddress(name, withWorkspaceUrl(magicLinkPath({ kind, id })));

/** Says what it finds, the best so far, until it is through or `signal` breaks it off. */
type Look = (query: string, onFound: (items: Mentionable[]) => void, signal: AbortSignal) => Promise<void>;

const knownIn = (chatId: string | undefined): Look => async (_query, onFound, signal) => {
  const [flows, personas, servers] = await Promise.all([
    flowService.loadFlows().catch(() => []),
    personasService.list().catch(() => []),
    mcpService.loadServerConfigs().catch(() => []),
  ]);
  const apps = Array.isArray(servers) ? servers : [];
  const items = [
    ...agentsToChoose(flows).map(({ id, name, description }): Mentionable => ({
      kind: 'agent', id: `agent:${id}`, name, note: description, words: linkTo('flow', name, id),
    })),
    ...personas.map(({ id, name }): Mentionable => ({
      kind: 'agent', id: `memory:${id}`, name,
      words: wordsForAddress(name, withWorkspaceUrl(`/personas/${encodeURIComponent(id)}`)),
    })),
    ...apps.map(({ name, shownName = name }): Mentionable => ({
      kind: 'app', id: name, name: shownName, words: linkTo('mcp-server', shownName, name), app: { server: name },
    })),
  ];
  onFound([...items]);
  const response = await fetch(`/api/reference-search/apps${chatId === undefined ? '' : `?conversationId=${encodeURIComponent(chatId)}`}`, { signal });
  if (!response.ok) return;
  await readJsonEventStream<AppParts>(response, ({ app, parts }) => {
    items.push(...parts.map(({ kind, id, name, about }): Mentionable => ({
      kind, id: `${app}:${id}`, name, note: [shownServerName(apps, app), about].filter(Boolean).join(' · '),
      words: wordsForAddress(name, withWorkspaceUrl(magicLinkPath({ kind: 'mcp-server', id: app, extra: { [kind]: id } }))),
      app: { server: app, ...(kind === 'tool' ? { tool: id } : {}) },
    })));
    onFound([...items]);
  });
};

function pathIn(folder: string, path: string): string {
  const inside = path.startsWith(folder) ? path.slice(folder.length).replace(/^[\\/]+/, '') : path;
  return inside.replaceAll('\\', '/');
}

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

/** What was found last stays until there is something new, and what was found for the same words until all is found again. */
function useFound(query: string | undefined, look: Look): Found | undefined {
  const [found, setFound] = useState<Found>();
  useEffect(() => {
    if (query === undefined) return undefined;
    const leaving = new AbortController();
    let items: Mentionable[] = [];
    const show = (isThrough: boolean) => {
      if (leaving.signal.aborted) return;
      setFound(before => !isThrough && before?.isThrough && before.query === query ? before : { query, items, isThrough });
    };
    void look(query, next => {
      items = next;
      if (items.length) show(false);
    }, leaving.signal).catch(() => undefined).then(() => show(true));
    return () => leaving.abort();
  }, [query, look]);
  return found;
}

/** Names that begin with what was typed come first, then those that have it somewhere, then those it says something about. */
function closest(query: string, items: readonly Mentionable[]): Mentionable[] {
  const typed = query.trim().toLocaleLowerCase();
  const distance = ({ name }: Mentionable) => {
    const at = name.toLocaleLowerCase().indexOf(typed);
    return at === 0 ? 0 : at > 0 ? 1 : 2;
  };
  return items
    .filter(({ name, note }) => isFound(query, name, note))
    .map(item => ({ item, far: distance(item) }))
    .sort((one, other) => one.far - other.far)
    .map(({ item }) => item);
}

const nothing: { items: Mentionable[]; isSearching: boolean } = { items: [], isSearching: false };

/**
 * Files, chats, agents, apps with their tools and resources, and saved variables with this name. Where nothing has it,
 * the "@" is no name: writing on behind it does not search again.
 */
export function useMentions(search: Search | undefined, { chatId, folder }: { chatId?: string; folder?: string }) {
  const { findChats } = useChatActions();
  const [noName, setNoName] = useState<Search & { folder?: string }>();
  const { globalEnvVars } = useStorage();
  const isNoName = search !== undefined && noName !== undefined && noName.folder === folder
    && noName.start === search.start && search.query.startsWith(noName.query);
  const query = isNoName ? undefined : search?.query;
  const isOpen = query !== undefined;
  const asked = useDebouncedValue(query?.trim(), 120);

  const lookForKnown = useMemo(() => knownIn(chatId), [chatId]);
  const lookForFiles = useMemo(() => filesIn(folder), [folder]);
  const lookForChats = useCallback<Look>(async (title, onFound) => {
    const rows = await findChats(title);
    onFound(rows.slice(0, shownPerKind).map(row => ({
      kind: 'chat', id: row.id, name: row.title, words: linkTo('conversation', row.title, row.id),
    })));
  }, [findChats]);
  const known = useFound(isOpen ? '' : undefined, lookForKnown);
  const found = [useFound(asked, lookForFiles), useFound(asked, lookForChats)];

  if (!search || !isOpen) return nothing;
  const typed = query.trim();
  const variables = Object.keys(globalEnvVars).map((name): Mentionable => ({
    kind: 'variable', id: name, name, words: `\`\${global:${name}}\``,
  }));
  const near = closest(query, [...known?.items ?? [], ...typed ? variables : []]);
  const ofKind = (kind: Mentionable['kind']) => near.filter(item => item.kind === kind).slice(0, shownPerKind);
  const parts = typed ? [...ofKind('tool'), ...ofKind('resource'), ...ofKind('variable')] : [];
  const isAsked = (one: Found | undefined) => one?.query === typed;
  const others = found.flatMap(one => one?.items.filter(({ name }) => isAsked(one) || isFound(query, name)) ?? []);
  const items = [...ofKind('agent'), ...ofKind('app'), ...parts, ...others];
  const isSearching = !known?.isThrough || !found.every(one => isAsked(one) && one?.isThrough);
  if (typed && !items.length && !isSearching) setNoName({ ...search, folder });
  return { items, isSearching };
}
