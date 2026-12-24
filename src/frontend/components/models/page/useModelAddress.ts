import { useSearchParams } from 'next/navigation';
import { addPageOf } from './AddModelSheet';

type Named = Record<string, string | null>;

/** Marks a place in the browser's history that a click on this page made, so closing goes back instead of leaving a second one. */
const OPENED_HERE = 'flujoModelsOpenedHere';
const isOpenedHere = () => Boolean((window.history.state as Record<string, unknown> | null)?.[OPENED_HERE]);
const push = (address: string) => window.history.pushState({ [OPENED_HERE]: true }, '', address);
const replace = (address: string) => window.history.replaceState({ [OPENED_HERE]: isOpenedHere() }, '', address);

const NO_WAY = { add: null, setup: null };

/** What is open stands in the address: `?edit=<id>` an AI, `?add=…` a way to add one above it. Back closes the upper one. */
export function useModelAddress() {
  const params = useSearchParams();
  const hrefOf = (changes: Named) => {
    const next = new URLSearchParams(params);
    for (const [name, value] of Object.entries(changes)) {
      if (value === null) next.delete(name);
      else next.set(name, value);
    }
    const query = next.toString();
    return `/models${query ? `?${query}` : ''}`;
  };
  const close = (closed: Named) => {
    if (isOpenedHere()) window.history.back();
    else replace(hrefOf(closed));
  };
  const openId = params.get('edit') ?? undefined;
  const hrefOfModel = (id: string) => hrefOf({ ...NO_WAY, edit: id });
  const openModel = (id: string) => (params.has('edit') || params.has('add') ? replace : push)(hrefOfModel(id));
  return {
    openId,
    addPage: addPageOf(params.get('add'), params.get('setup')),
    hrefOfModel,
    openModel,
    add: () => push(hrefOf({ add: '1', setup: null })),
    /** The way to sign in again, above the AI that needs it. */
    signIn: (id: string, setup: string) => {
      if (openId !== id) openModel(id);
      push(hrefOf({ edit: id, add: '1', setup }));
    },
    close: () => close({ ...NO_WAY, edit: null }),
    closeAdd: () => close(NO_WAY),
  };
}
