import { v4 as uuid } from 'uuid';
import type { Core } from './core';
import type { UndoOffer } from './state';

/** Takes the offer back, or puts another one in its place. */
export type ChangeOffer = (instead?: UndoOffer) => void;

/** What this person can still undo, wherever they did it. The frame around the page shows it. */
export function createUndos(core: Core) {
  const set = (id: string, offer: UndoOffer | undefined) => {
    const undos = new Map(core.state.getState().undos);
    if (offer) undos.set(id, offer);
    else undos.delete(id);
    core.setLocal({ undos });
    core.publish();
  };
  const take = (id: string) => {
    const offer = core.state.getState().undos.get(id);
    if (offer) set(id, undefined);
    return offer;
  };

  return {
    offer(first: UndoOffer): ChangeOffer {
      const id = uuid();
      set(id, first);
      return instead => {
        if (core.state.getState().undos.has(id)) set(id, instead);
      };
    },
    undo: async (id: string) => { await take(id)?.undo(); },
    /** The person does not want to undo it. */
    letGo: (id: string) => { take(id)?.letGo?.(); },
  };
}

export type Undos = ReturnType<typeof createUndos>;
