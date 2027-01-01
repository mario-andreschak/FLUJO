import { useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { useTour } from '@/frontend/contexts/TourContext';
import { isTouchDevice } from '@/frontend/utils/keyboard';
import type { DraftChange } from '../store';
import { useChatActions, useChatStore } from '../store/react';
import { writeInto, type Written } from './writing';

/** The text of a box, which is the draft in the store, and its cursor. */
export function useBoxText(box: string) {
  const store = useChatActions();
  const draft = useChatStore(state => state.drafts.get(box));
  const text = draft?.text ?? '';
  const field = useRef<HTMLTextAreaElement>(null);
  /** Where the cursor goes as soon as the text just written stands in the field. */
  const goTo = useRef<number>(undefined);
  /** Undefined while the cursor is somewhere else. */
  const [cursor, setCursor] = useState<number>();
  const [asked, focus] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (asked) field.current?.focus();
  }, [asked]);
  const { isActive: isTourOpen } = useTour();
  const takeCursor = useEffectEvent(() => { if (!isTouchDevice() && !isTourOpen) field.current?.focus(); });
  useEffect(() => takeCursor(), [box]);
  useLayoutEffect(() => {
    const place = goTo.current;
    if (place === undefined || !field.current) return;
    goTo.current = undefined;
    field.current.setSelectionRange(place, place);
    if (place === text.length) field.current.scrollTop = field.current.scrollHeight;
  }, [text, asked]);

  const readCursor = () => {
    if (goTo.current !== undefined) return;
    const { selectionStart, selectionEnd } = field.current!;
    setCursor(document.activeElement === field.current && selectionStart === selectionEnd ? selectionStart : undefined);
  };
  const write = (written: Written, more: DraftChange = {}) => {
    goTo.current = written.cursor;
    store.changeDraft(box, { ...more, text: written.text });
    setCursor(written.cursor);
    focus();
  };

  return {
    text,
    draft,
    cursor,
    focus,
    /** Back into the text after something else, unless that brings up a keyboard nobody asked for. */
    comeBack: () => { if (!isTouchDevice()) focus(); },
    write,
    /** Puts words where the cursor is. */
    insert(words: string) {
      const { selectionStart = 0, selectionEnd = 0 } = field.current ?? {};
      write(writeInto(store.getState().drafts.get(box)?.text ?? '', selectionStart, selectionEnd, words));
    },
    /** How much text the window holds: more than that nobody reads in a box. */
    room() {
      const { fontSize, lineHeight } = window.getComputedStyle(field.current!);
      const letter = (parseFloat(fontSize) || 16) / 2;
      return {
        rows: window.innerHeight / (parseFloat(lineHeight) || letter * 3),
        columns: (field.current!.clientWidth || window.innerWidth) / letter,
      };
    },
    fieldProps: {
      ref: field,
      value: text,
      mentions: draft?.mentions,
      onChange: ({ currentTarget }: { currentTarget: HTMLTextAreaElement }) => {
        store.changeDraft(box, { text: currentTarget.value });
        readCursor();
      },
      onSelect: readCursor,
      onFocus: readCursor,
      onBlur: () => setCursor(undefined),
    },
  };
}

export type BoxTextState = ReturnType<typeof useBoxText>;
