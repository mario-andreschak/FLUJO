import { useRef } from 'react';
import { useSearchParams } from 'next/navigation';

export type Opened =
  | { kind: 'machine'; id: string }
  /** `on` is missing for a team of this computer. */
  | { kind: 'team'; id: string; on?: string }
  | { kind: 'outside'; id: string };

export const ADD_PAGES = ['choose', 'invite', 'paste', 'cloud', 'agent'] as const;
export type AddPage = typeof ADD_PAGES[number];

type Changes = Record<string, string | null>;
const NOTHING_OPEN: Changes = { machine: null, team: null, on: null, outside: null, show: null };

export function openedIn(params: URLSearchParams): Opened | undefined {
  const machine = params.get('machine');
  if (machine) return { kind: 'machine', id: machine };
  const team = params.get('team');
  if (team) return { kind: 'team', id: team, on: params.get('on') ?? undefined };
  const outside = params.get('outside');
  return outside ? { kind: 'outside', id: outside } : undefined;
}

function changesFor(opened: Opened): Changes {
  switch (opened.kind) {
    case 'machine': return { ...NOTHING_OPEN, machine: opened.id };
    case 'team': return { ...NOTHING_OPEN, team: opened.id, on: opened.on ?? null };
    case 'outside': return { ...NOTHING_OPEN, outside: opened.id };
  }
}

const addPageOf = (value: string | null): AddPage | undefined =>
  value === null ? undefined : ADD_PAGES.find((page) => page === value) ?? 'choose';

/**
 * What is open stands in the address: `?view=map`, `?machine=<id>`, `?team=<id>&on=<machine>`, `?outside=<id>`,
 * `?add=invite` and `?accounts=1`. Back closes it.
 */
export function useMachinesAddress() {
  const params = useSearchParams();
  /** How many steps back stay on this page. */
  const ourSteps = useRef(0);
  const opened = openedIn(params);
  const hrefOf = (changes: Changes) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `/fleet${query ? `?${query}` : ''}`;
  };
  const replace = (changes: Changes) => window.history.replaceState(null, '', hrefOf(changes));
  const push = (changes: Changes) => {
    ourSteps.current += 1;
    window.history.pushState(null, '', hrefOf(changes));
  };
  const close = (changes: Changes) => {
    if (ourSteps.current) {
      ourSteps.current -= 1;
      window.history.back();
    } else replace(changes);
  };
  const isMap = params.get('view') === 'map';
  const addPage = addPageOf(params.get('add'));
  return {
    isMap,
    showMap: (map: boolean) => window.history.pushState(null, '', hrefOf({ view: map ? 'map' : null })),
    opened,
    /** The part of the details an address leads to, such as `reach`. */
    part: params.get('show') ?? undefined,
    hrefOfOpened: (next: Opened) => hrefOf({ ...changesFor(next), add: null, accounts: null }),
    open: (next: Opened, part?: string) => {
      const changes = { ...changesFor(next), show: part ?? null, add: null, accounts: null };
      if (opened || addPage) replace(changes);
      else push(changes);
    },
    close: () => close(NOTHING_OPEN),
    addPage,
    add: (page: AddPage) => (addPage ? replace({ add: page }) : push({ add: page })),
    closeAdd: () => close({ add: null }),
    isAccountsOpen: params.has('accounts'),
    openAccounts: () => push({ accounts: '1' }),
    closeAccounts: () => close({ accounts: null }),
  };
}

export type MachinesAddress = ReturnType<typeof useMachinesAddress>;
