'use client';

import { useEffect, useRef } from 'react';
import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import AutomationForm, { type AutomationFormProps, type AutomationWork } from './AutomationForm';

export interface AutomationSheetProps extends Omit<AutomationFormProps, 'work' | 'onWork'> {
  /** Closed when missing. */
  work?: AutomationWork;
  /** Closed with changes that are not saved. */
  onLeft: (work: AutomationWork) => void;
}

/** A new or an existing automation on one page. */
export default function AutomationSheet({ work, onLeft, onSaved, ...form }: AutomationSheetProps) {
  const { t } = useI18n();
  const unsaved = useRef<AutomationWork>(undefined);
  const openId = work?.id;
  const resumed = work?.isChanged ? work : undefined;
  useEffect(() => {
    if (!unsaved.current || unsaved.current.id === openId) return;
    onLeft(unsaved.current);
    unsaved.current = undefined;
  }, [openId, onLeft]);
  useEffect(() => { if (resumed) unsaved.current = resumed; }, [resumed]);
  return (
    <Sheet open={work !== undefined} title={t(work?.isSaved ? 'automations.form.change' : 'automations.page.add')} onClose={form.onCancel}>
      {work && (
        <AutomationForm
          key={work.id}
          work={work}
          {...form}
          onWork={next => { unsaved.current = next; }}
          onSaved={id => { unsaved.current = undefined; onSaved(id); }}
        />
      )}
    </Sheet>
  );
}
