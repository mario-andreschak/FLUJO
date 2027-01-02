import { useCallback, useEffect, useMemo, useState } from 'react';
import orderBy from 'lodash/orderBy';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { flowService } from '@/frontend/services/flow';
import { mcpService } from '@/frontend/services/mcp';
import { personasService } from '@/frontend/services/personas';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { magicLinkPath, type MagicLinkKind } from '@/frontend/utils/magicLink';
import { shownServerName } from '@/frontend/utils/shownServerName';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import { fitTo } from '@/shared/utils/searchWords';
import type { Flow } from '@/shared/types/flow';
import type { AppPart, AppParts, ReferenceFileMatches } from '@/shared/types/referenceSearch';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';
import { stepsOfAgent } from '@/utils/shared/stepsOfAgent';
import { wordsForAddress } from '../store';
import { useChatActions } from '../store/react';
import { isFound } from '@/frontend/components/ui/options';
import type { Search } from './writing';

export interface Mentionable {
  kind: 'agent' | 'step' | 'app' | AppPart['kind'] | 'variable' | 'file' | 'chat';
  id: string;
  name: string;
  note?: string;
  /** Words that find it but are not shown. */
  search?: string;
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

const plain = (path: string) => path.replaceAll('\\', '/');
/** Windows does not tell small letters from capital ones. */
const keyOf = (path: string) => /^[a-z]:/i.test(path) ? path.toLowerCase() : path;

/** A file, as the AI finds it: by its path in the folder of the chat. */
function fileAt(folder: string | undefined, path: string, end = ''): Mentionable {
  const whole = plain(path);
  const root = folder && plain(folder).replace(/\/*$/, '/');
  const relative = `${root && keyOf(whole).startsWith(keyOf(root)) ? whole.slice(root.length) : whole}${end}`;
  const [name] = /[^/]*\/?$/.exec(relative)!;
  const shown = folder ? relative : name;
  return { kind: 'file', id: keyOf(whole), name, ...(shown === name ? {} : { note: shown }), search: whole, words: `\`${shown}\`` };
}

/** What an app read from a file of this computer is that file. */
function fileOfResource(uri: string): string | undefined {
  if (!/^file:/i.test(uri) || !URL.canParse(uri)) return undefined;
  try {
    return decodeURIComponent(new URL(uri).pathname).replace(/^\/(?=[a-z]:)/i, '');
  } catch {
    return undefined;
  }
}

/** One names a step where there are several. */
function stepsToName(agent: Flow | undefined): Mentionable[] {
  const steps = stepsOfAgent(agent);
  return agent && steps.length > 1 ? steps.filter(({ name }) => name).map(({ id, name }) => ({
    kind: 'step', id: `${agent.id}:${id}`, name,
    words: wordsForAddress(name, withWorkspaceUrl(magicLinkPath({ kind: 'flow-editor', id: agent.id, extra: { step: id } }))),
  })) : [];
}

const knownIn = (chatId: string | undefined, folder: string | undefined, agent: string | undefined): Look => async (_query, onFound, signal) => {
  const [flows, personas, servers] = await Promise.all([
    flowService.loadFlows().catch(() => []),
    personasService.list().catch(() => []),
    mcpService.loadServerConfigs().catch(() => []),
  ]);
  const apps = Array.isArray(servers) ? servers : [];
  const items = [
    ...stepsToName(flows.find(({ id }) => id === agent)),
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
    items.push(...parts.map(({ kind, id, name, about }): Mentionable => {
      const file = kind === 'resource' ? fileOfResource(id) : undefined;
      if (file !== undefined) return { ...fileAt(folder, file), app: { server: app } };
      return {
        kind, id: `${app}:${id}`, name,
        note: [shownServerName(apps, app), ...(kind === 'tool' ? [] : [about])].filter(Boolean).join(' · '),
        ...(kind === 'tool' && about ? { search: about } : {}),
        words: wordsForAddress(name, withWorkspaceUrl(magicLinkPath({ kind: 'mcp-server', id: app, extra: { [kind]: id } }))),
        app: { server: app, ...(kind === 'tool' ? { tool: id } : {}) },
      };
    }));
    onFound([...items]);
  });
};

const filesIn = (folder: string | undefined): Look => async (query, onFound, signal) => {
  if (!query || !folder) return;
  const address = new URLSearchParams({ q: query, roots: JSON.stringify([folder]) });
  const response = await fetch(`/api/reference-search/files?${address}`, { signal });
  if (!response.ok) return;
  await readJsonEventStream<ReferenceFileMatches>(response, ({ items }) => onFound(
    items.map(({ path, isDirectory }) => fileAt(folder, path, isDirectory ? '/' : '')),
  ));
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

/** What the name fits best, whatever it is. Of the same fit files come first, the shortest name before the others. */
function closest(typed: string, items: readonly Mentionable[]): Mentionable[] {
  const isPath = typed.includes('/');
  const fitOf = fitTo(typed);
  const fits = items.flatMap(item => {
    const isFile = item.kind === 'file';
    const fit = fitOf(isPath && isFile ? (item.search ?? item.note ?? item.name) : item.name, [item.note, item.search].filter(Boolean).join(' '));
    return fit === undefined ? [] : [{ item, fit, isFile, length: isFile ? item.name.length : 0 }];
  });
  return orderBy(fits, ['fit', 'isFile', 'length'], ['asc', 'desc', 'asc']).map(({ item }) => item);
}

/** Each thing once, of files all that fit and of every other kind the first few. */
function firstOfEachKind(items: readonly Mentionable[]): Mentionable[] {
  const seen = new Set<string>();
  const counts: Partial<Record<Mentionable['kind'], number>> = {};
  return items.filter(({ kind, id }) => {
    const { [kind]: count = 0 } = counts;
    if ((kind !== 'file' && count === shownPerKind) || seen.has(`${kind}:${id}`)) return false;
    seen.add(`${kind}:${id}`);
    counts[kind] = count + 1;
    return true;
  });
}

const nothing: { items: Mentionable[]; isSearching: boolean } = { items: [], isSearching: false };

/**
 * Files, chats, agents, the steps of the one that answers, apps with their tools and resources, and saved variables
 * with this name. Where nothing has it, the "@" is no name: writing on behind it does not search again.
 */
export function useMentions(search: Search | undefined, { chatId, folder, agent }: { chatId?: string; folder?: string; agent?: string }) {
  const { findChats } = useChatActions();
  const [noName, setNoName] = useState<Search & { folder?: string }>();
  const { globalEnvVars } = useStorage();
  const isNoName = search !== undefined && noName !== undefined && noName.folder === folder
    && noName.start === search.start && search.query.startsWith(noName.query);
  const query = isNoName ? undefined : search?.query;
  const isOpen = query !== undefined;
  const asked = useDebouncedValue(query?.trim(), 120);

  const lookForKnown = useMemo(() => knownIn(chatId, folder, agent), [chatId, folder, agent]);
  const lookForFiles = useMemo(() => filesIn(folder), [folder]);
  const lookForChats = useCallback<Look>(async (title, onFound) => {
    const rows = await findChats(title);
    onFound(rows.slice(0, shownPerKind).map(row => ({
      kind: 'chat', id: row.id, name: row.title, words: linkTo('conversation', row.title, row.id),
    })));
  }, [findChats]);
  const known = useFound(isOpen ? '' : undefined, lookForKnown);
  const found = [useFound(asked, lookForFiles), useFound(asked, lookForChats)];

  const typed = query?.trim();
  const [files, chats] = found.map(one => one?.items);
  const named = known?.items;
  const items = useMemo(() => {
    if (typed === undefined) return [];
    if (!typed) return firstOfEachKind(closest(typed, [...(named ?? []).filter(({ kind }) => kind !== 'tool' && kind !== 'resource'), ...chats ?? []]));
    const variables = Object.keys(globalEnvVars).map((name): Mentionable => ({
      kind: 'variable', id: name, name, words: `\`\${global:${name}}\``,
    }));
    return firstOfEachKind(closest(typed, [...files ?? [], ...named ?? [], ...variables, ...chats ?? []]));
  }, [typed, files, named, chats, globalEnvVars]);

  if (!search || !isOpen) return nothing;
  const isAsked = (one: Found | undefined) => one?.query === typed;
  const isSearching = !known?.isThrough || !found.every(one => isAsked(one) && one?.isThrough);
  if (typed && !items.length && !isSearching) setNoName({ ...search, folder });
  return { items, isSearching };
}
