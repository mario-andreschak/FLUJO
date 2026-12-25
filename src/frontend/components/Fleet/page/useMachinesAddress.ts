import { usePageAddress, type AddressChanges } from '@/frontend/hooks/usePageAddress';

export type Opened =
  | { kind: 'machine'; id: string }
  /** `on` is missing for a team of this computer. */
  | { kind: 'team'; id: string; on?: string }
  | { kind: 'outside'; id: string };

const ADD_PAGES = ['choose', 'invite', 'paste', 'cloud', 'agent'] as const;
export type AddPage = typeof ADD_PAGES[number];

const NOTHING_OPEN: AddressChanges = { machine: null, team: null, on: null, outside: null, show: null, beside: null };

export function openedIn(params: URLSearchParams): Opened | undefined {
  const machine = params.get('machine');
  if (machine) return { kind: 'machine', id: machine };
  const team = params.get('team');
  if (team) return { kind: 'team', id: team, on: params.get('on') ?? undefined };
  const outside = params.get('outside');
  return outside ? { kind: 'outside', id: outside } : undefined;
}

function changesFor(opened: Opened): AddressChanges {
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
  const { params, hrefOf, goTo, open, exchange, close, replace } = usePageAddress('/fleet');
  const opened = openedIn(params);
  const isBeside = params.has('beside');
  const addPage = addPageOf(params.get('add'));
  return {
    isMap: params.get('view') === 'map',
    /** What is open stays marked, but its details never cover the map or the list the person asked for. */
    showMap: (isMap: boolean) => goTo({ view: isMap ? 'map' : null, beside: opened ? '1' : null }),
    opened,
    /** `&beside=1`: the details only stand beside the list or the map, and stay away where there is no room for both. */
    isBeside,
    /** The part of the details an address leads to, such as `reach`. */
    part: params.get('show') ?? undefined,
    hrefOfOpened: (next: Opened) => hrefOf({ ...changesFor(next), add: null, accounts: null }),
    open: (next: Opened, part?: string) =>
      ((opened && !isBeside) || addPage ? exchange : open)({ ...changesFor(next), show: part ?? null, add: null, accounts: null }),
    /** The same thing has another address now. */
    becomes: (next: Opened) => exchange({ ...changesFor(next), beside: isBeside ? '1' : null }),
    close: () => close(NOTHING_OPEN),
    /** For something that is gone: closes its details, if they are still the open ones, and no step leads to them. */
    leave: (id: string) => { if (openedIn(new URLSearchParams(window.location.search))?.id === id) replace(NOTHING_OPEN); },
    addPage,
    add: (page: AddPage) => (addPage ? exchange : open)({ add: page }),
    closeAdd: () => close({ add: null }),
    isAccountsOpen: params.has('accounts'),
    openAccounts: () => open({ accounts: '1' }),
    closeAccounts: () => close({ accounts: null }),
  };
}

export type MachinesAddress = ReturnType<typeof useMachinesAddress>;
