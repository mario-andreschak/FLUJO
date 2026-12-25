import { usePageAddress } from '@/frontend/hooks/usePageAddress';
import { addPageOf } from './AddModelSheet';

const NO_WAY = { add: null, setup: null };

/** What is open stands in the address: `?edit=<id>` an AI, `?add=…` a way to add one above it. Back closes the upper one. */
export function useModelAddress() {
  const { params, hrefOf, replace, open, close } = usePageAddress('/models');
  const openId = params.get('edit') ?? undefined;
  const hrefOfModel = (id: string) => hrefOf({ ...NO_WAY, edit: id });
  const openModel = (id: string) => (params.has('edit') || params.has('add') ? replace : open)(hrefOfModel(id));
  return {
    openId,
    addPage: addPageOf(params.get('add'), params.get('setup')),
    hrefOfModel,
    openModel,
    add: () => open(hrefOf({ add: '1', setup: null })),
    /** The way to sign in again, above the AI that needs it. */
    signIn: (id: string, setup: string) => {
      if (openId !== id) openModel(id);
      open(hrefOf({ edit: id, add: '1', setup }));
    },
    close: () => close({ ...NO_WAY, edit: null }),
    closeAdd: () => close(NO_WAY),
  };
}
