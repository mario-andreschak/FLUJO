'use client';

import { useEffect, useRef, useState } from 'react';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import AutomationForm, { type AutomationFormProps, type AutomationWork } from './AutomationForm';

export interface AutomationSheetProps extends Omit<AutomationFormProps, 'work' | 'onWork' | 'isOpen'> {
  /** Closed when missing. */
  work?: AutomationWork;
  /** Closed with changes that are not saved. */
  onLeft: (work: AutomationWork) => void;
}

/** Keeps what was filled in when the window is left without saving. */
export default function AutomationSheet({ work, onLeft, onSaved, ...form }: AutomationSheetProps) {
  const unsaved = useRef<AutomationWork>(undefined);
  const openId = work?.id;
  /** Stays while the sheet slides away. */
  const [shown, setShown] = useState(work);
  if (work && work !== shown) setShown(work);
  const [opening, setOpening] = useState(0);
  useResetOnChange(openId, id => { if (id) setOpening(count => count + 1); });
  const resumed = work?.isChanged ? work : undefined;
  useEffect(() => {
    if (!unsaved.current || unsaved.current.id === openId) return;
    onLeft(unsaved.current);
    unsaved.current = undefined;
  }, [openId, onLeft]);
  useEffect(() => { if (resumed) unsaved.current = resumed; }, [resumed]);
  return shown && (
    <AutomationForm
      key={opening}
      work={shown}
      isOpen={work !== undefined}
      {...form}
      onWork={next => { unsaved.current = next; }}
      onSaved={id => { unsaved.current = undefined; onSaved(id); }}
    />
  );
}
