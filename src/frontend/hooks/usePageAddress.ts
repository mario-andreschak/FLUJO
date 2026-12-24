import { useSearchParams } from 'next/navigation';

/** Names in an address and what they become; `null` takes one away. */
export type AddressChanges = Record<string, string | null>;

/** Marks a place in the browser's history that a click on the page made, so closing goes back instead of leaving a second one. */
const OPENED_HERE = 'flujoOpenedHere';
const isOpenedHere = () => Boolean((window.history.state as Record<string, unknown> | null)?.[OPENED_HERE]);

/** What is open on a page stands in its address, so a link leads there and Back closes it. */
export function usePageAddress(path: string) {
  const params = useSearchParams();
  const changed = (from: URLSearchParams | string, changes: AddressChanges) => {
    const next = new URLSearchParams(from);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `${path}${query ? `?${query}` : ''}`;
  };
  const addressNow = (changes: AddressChanges) => changed(window.location.search, changes);
  const replace = (changes: AddressChanges) => window.history.replaceState(null, '', addressNow(changes));
  return {
    params,
    hrefOf: (changes: AddressChanges) => changed(params, changes),
    /** Another view of the page: a step of its own. */
    goTo: (changes: AddressChanges) => window.history.pushState(null, '', addressNow(changes)),
    /** Opens something, and `close` leads back to here. */
    open: (changes: AddressChanges) => window.history.pushState({ [OPENED_HERE]: true }, '', addressNow(changes)),
    /** Shows something else in the place of what is open. It is no step: `close` leads to where the first one was opened. */
    exchange: (changes: AddressChanges) => window.history.replaceState({ [OPENED_HERE]: isOpenedHere() }, '', addressNow(changes)),
    close: (changes: AddressChanges) => {
      if (isOpenedHere()) window.history.back();
      else replace(changes);
    },
    /** Without a step, also for what is gone, so that no step leads to it again. */
    replace,
  };
}
