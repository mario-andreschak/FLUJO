import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import { addPageOf } from './AddModelSheet';

/** What is open stands in the address: `?edit=<id>` an AI, `?add=…` a way to add one. Back closes it. */
export function useModelAddress() {
  const params = useSearchParams();
  const isOurs = useRef(false);
  const hrefOf = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `/models${query ? `?${query}` : ''}`;
  };
  const hasSomethingOpen = params.has('edit') || params.has('add');
  const go = (address: string) => {
    if (hasSomethingOpen) window.history.replaceState(null, '', address);
    else {
      isOurs.current = true;
      window.history.pushState(null, '', address);
    }
  };
  const closed = { edit: null, add: null, setup: null };
  return {
    openId: params.get('edit') ?? undefined,
    addPage: addPageOf(params.get('add'), params.get('setup')),
    hrefOfModel: (id: string) => hrefOf({ ...closed, edit: id }),
    openModel: (id: string) => go(hrefOf({ ...closed, edit: id })),
    add: (setup?: string) => go(hrefOf({ ...closed, add: '1', setup: setup ?? null })),
    close: () => {
      if (isOurs.current) {
        isOurs.current = false;
        window.history.back();
      } else window.history.replaceState(null, '', hrefOf(closed));
    },
  };
}
