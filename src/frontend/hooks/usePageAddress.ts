import { stepBack } from '@/frontend/utils/onTop';
import { useSearchOf, writeAddress } from './useSearchOf';

/** Names in an address and what they become; `null` takes one away. */
export type AddressChanges = Record<string, string | null>;

/** Marks a place in the browser's history that a click on the page made, so closing goes back instead of leaving a second one. */
const OPENED_HERE = 'flujoOpenedHere';
const isOpenedHere = () => Boolean((window.history.state as Record<string, unknown> | null)?.[OPENED_HERE]);

/** What is open on a page stands in its address, so a link leads there and Back closes it. */
export function usePageAddress(path: string) {
  const params = useSearchOf(path);
  const changed = (from: URLSearchParams | string, changes: AddressChanges) => {
    const next = new URLSearchParams(from);
    const hash = typeof window !== 'undefined' && from === window.location.search && window.location.hash.length > 1
      ? new URLSearchParams(window.location.hash.slice(1))
      : undefined;
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) {
        next.delete(name);
        hash?.delete(name);
      } else next.set(name, value);
    }
    const query = next.toString();
    const rest = hash?.toString();
    return `${path}${query ? `?${query}` : ''}${rest ? `#${rest}` : ''}`;
  };
  /** Does nothing once the person is on another page: an answer that comes late never changes the address of that one. */
  const write = (how: 'pushState' | 'replaceState', changes: AddressChanges, state?: Record<string, unknown>) => {
    if (window.location.pathname === path) writeAddress(how, changed(window.location.search, changes), state);
  };
  const replace = (changes: AddressChanges) => write('replaceState', changes);
  return {
    params,
    hrefOf: (changes: AddressChanges) => changed(params, changes),
    /** Another view of the page: a step of its own. */
    goTo: (changes: AddressChanges) => write('pushState', changes),
    /** Opens something, and `close` leads back to here. */
    open: (changes: AddressChanges) => write('pushState', changes, { [OPENED_HERE]: true }),
    /** Shows something else in the place of what is open. It is no step: `close` leads to where the first one was opened. */
    exchange: (changes: AddressChanges) => write('replaceState', changes, { [OPENED_HERE]: isOpenedHere() }),
    close: (changes: AddressChanges) => {
      if (window.location.pathname === path && isOpenedHere()) stepBack();
      else replace(changes);
    },
    /** Without a step, also for what is gone, so that no step leads to it again. */
    replace,
  };
}
