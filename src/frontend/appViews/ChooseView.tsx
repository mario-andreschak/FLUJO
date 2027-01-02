'use client';

import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { endChoosing } from './opening';
import { ViewChooser } from './ViewChooser';
import type { Goal } from './views';

/** A person opens a view, from wherever they are. */
export default function ChooseView({ goal }: { goal: Goal }) {
  const { t } = useI18n();
  return <Sheet open title={t('views.choose.title')} width="lg" onClose={endChoosing}><ViewChooser goal={goal} /></Sheet>;
}
