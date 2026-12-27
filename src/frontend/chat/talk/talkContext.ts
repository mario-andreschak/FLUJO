import { createContext, useContext } from 'react';
import type { ReadingColumnProps } from './types';

/** What the parts of the talk need, wherever they stand. */
export type TalkContextValue = Pick<
  ReadingColumnProps,
  | 'unfolded' | 'shownWork' | 'folder' | 'helpers' | 'editor' | 'readAloud' | 'copied' | 'askingAgain' | 'onlyForward' | 'versions' | 'meeting' | 'renderSlot' | 'renderStep'
  | 'onReadHelper' | 'onOpenVersion' | 'onUnfold' | 'onAction'
>;

export const TalkContext = createContext<TalkContextValue | undefined>(undefined);

export function useTalk(): TalkContextValue {
  const talk = useContext(TalkContext);
  if (!talk) throw new Error('This part belongs into the reading column.');
  return talk;
}
