import { useEffect, useState } from 'react';
import { useDebouncedValue } from '@/frontend/hooks/timing';
import type { RegistryListResponse, RegistryServerResult } from '@/utils/mcp/registry';

const PER_PAGE = 30;
const TYPING_MS = 300;

interface MarketPage {
  results: RegistryServerResult[];
  next?: string;
}

async function read(search: string, cursor?: string, signal?: AbortSignal): Promise<MarketPage> {
  const params = new URLSearchParams({ limit: String(PER_PAGE), search, ...(cursor ? { cursor } : {}) });
  const response = await fetch(`/api/mcp-registry?${params}`, { signal });
  // The place in the list is only kept for a while; then the search starts anew and adds what is not shown yet.
  if (response.status === 410 && cursor) return read(search, undefined, signal);
  const answer = await response.json() as RegistryListResponse & { success?: boolean; error?: string };
  if (!response.ok || answer.success === false) throw new Error(answer.error || String(response.status));
  const results = answer.servers ?? [];
  return { results, next: results.length ? answer.metadata?.nextCursor : undefined };
}

interface Found extends MarketPage {
  search: string;
  failed?: string;
}

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** What the open market of apps has for some words, while the person types them. */
export function useMarket(words: string) {
  const search = useDebouncedValue(words.trim(), TYPING_MS);
  const [round, setRound] = useState(0);
  const [found, setFound] = useState<Found>();
  const [isLoadingMore, setIsLoadingMore] = useState(false);

  useEffect(() => {
    if (!search) return undefined;
    const reading = new AbortController();
    read(search, undefined, reading.signal).then(
      page => setFound({ search, ...page }),
      error => { if (!reading.signal.aborted) setFound({ search, results: [], failed: messageOf(error) }); },
    );
    return () => reading.abort();
  }, [search, round]);

  const isCurrent = found?.search === words.trim();
  const more = async () => {
    if (!found?.next) return;
    setIsLoadingMore(true);
    const { failed, ...page } = await read(found.search, found.next)
      .then(answer => ({ ...answer, failed: undefined }), (error: unknown) => ({ results: [], next: found.next, failed: messageOf(error) }));
    setFound(before => before?.search !== found.search ? before : {
      ...before,
      ...page,
      failed,
      results: [...new Map([...before.results, ...page.results].map(result => [result.server.name, result])).values()],
    });
    setIsLoadingMore(false);
  };

  return {
    results: words.trim() && found ? found.results : [],
    failed: isCurrent ? found.failed : undefined,
    isLoading: words.trim() !== '' && !isCurrent,
    isLoadingMore,
    /** Missing after a page did not come: then the person says when to try again. */
    more: isCurrent && found.next && !found.failed && !isLoadingMore ? () => void more() : undefined,
    tryAgain: () => {
      if (isCurrent && found.next) { void more(); return; }
      setFound(undefined);
      setRound(count => count + 1);
    },
  };
}
