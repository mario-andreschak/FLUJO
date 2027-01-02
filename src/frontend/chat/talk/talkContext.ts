import { createContext, useContext } from 'react';
import type { ReadingColumnProps } from './types';

/** What the parts of the talk need, wherever they stand. */
export type TalkContextValue = Pick<
  ReadingColumnProps,
  | 'unfolded' | 'shownWork' | 'folder' | 'helpers' | 'editor' | 'readAloud' | 'copied' | 'askingAgain' | 'onlyForward' | 'versions' | 'meeting' | 'renderSlot' | 'renderStep'
  | 'onShowHelpers' | 'onReadHelper' | 'onUnfold' | 'onAction'
> & {
  /** `answer`: the person comes from this answer and gets the other one at the same place. */
  onOpenVersion: (chatId: string, messageId: string, answer?: string) => void;
};

export const TalkContext = createContext<TalkContextValue | undefined>(undefined);

export function useTalk(): TalkContextValue {
  const talk = useContext(TalkContext);
  if (!talk) throw new Error('This part belongs into the reading column.');
  return talk;
}
