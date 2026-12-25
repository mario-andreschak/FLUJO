import { useSearchParams } from 'next/navigation';

type Named = Record<string, string | null>;

/** Marks a place in the browser's history that a click on the page made, so closing goes back instead of leaving a second one. */
const OPENED_HERE = 'flujoOpenedHere';
const isOpenedHere = () => Boolean((window.history.state as Record<string, unknown> | null)?.[OPENED_HERE]);

/** What is open on a page stands in its address, so a link leads to it and Back closes it. */
export function usePageAddress(path: string) {
  const params = useSearchParams();
  const hrefOf = (changes: Named) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `${path}${query ? `?${query}` : ''}`;
  };
  /** `keepsMark` when it stands for the same step as before. */
  const replace = (address: string, keepsMark = true) =>
    window.history.replaceState({ [OPENED_HERE]: keepsMark && isOpenedHere() }, '', address);
  return {
    params,
    hrefOf,
    replace,
    open: (address: string) => window.history.pushState({ [OPENED_HERE]: true }, '', address),
    close: (names: Record<string, null>) => {
      if (isOpenedHere()) window.history.back();
      else replace(hrefOf(names));
    },
  };
}
