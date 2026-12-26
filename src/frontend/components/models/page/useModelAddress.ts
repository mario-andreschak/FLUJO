import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { addPageOf } from './AddModelSheet';

const NO_WAY = { add: null, setup: null, repair: null };

/** What is open stands in the address: `?edit=<id>` an AI, `?add=…` a way to add one above it. Back closes the upper one. */
export function useModelAddress() {
  const { params, hrefOf, open, exchange, close, replace } = usePageAddress('/models');
  const openId = params.get('edit') ?? undefined;
  const openModel = (id: string) => (params.has('edit') || params.has('add') ? exchange : open)({ ...NO_WAY, edit: id });
  return {
    openId,
    /** A link that leads to the key of the open AI. */
    leadsToKey: params.get('repair') === 'key',
    addPage: addPageOf(params.get('add'), params.get('setup')),
    hrefOfModel: (id: string) => hrefOf({ ...NO_WAY, edit: id }),
    openModel,
    add: () => open({ add: '1', setup: null }),
    /** The way to sign in again, above the AI that needs it. */
    signIn: (id: string, setup: string) => {
      if (openId !== id) openModel(id);
      open({ edit: id, add: '1', setup });
    },
    close: () => close({ ...NO_WAY, edit: null }),
    /** What was open is gone. The list stays where it stands, and no step leads to it again. */
    leave: () => replace({ ...NO_WAY, edit: null }),
    closeAdd: () => close(NO_WAY),
  };
}
