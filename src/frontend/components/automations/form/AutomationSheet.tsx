'use client';

import { useEffect, useRef, useState } from 'react';
import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import AutomationForm, { type AutomationFormProps, type AutomationWork } from './AutomationForm';

export interface AutomationSheetProps extends Omit<AutomationFormProps, 'work' | 'onWork'> {
  onCancel: () => void;
  /** Closed when missing. */
  work?: AutomationWork;
  /** Closed with changes that are not saved. */
  onLeft: (work: AutomationWork) => void;
}

/** A new or an existing automation on one page. */
export default function AutomationSheet({ work, onLeft, onSaved, onCancel, ...form }: AutomationSheetProps) {
  const { t } = useI18n();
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
  return (
    <Sheet open={work !== undefined} title={t(shown?.isSaved ? 'automations.form.change' : 'automations.page.add')} onClose={onCancel}>
      <div inert={!work}>
        {shown && (
          <AutomationForm
            key={opening}
            work={shown}
            {...form}
            onWork={next => { unsaved.current = next; }}
            onSaved={id => { unsaved.current = undefined; onSaved(id); }}
          />
        )}
      </div>
    </Sheet>
  );
}
