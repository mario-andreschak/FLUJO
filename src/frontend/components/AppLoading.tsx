"use client";

import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';

/**
 * The frame while FLUJO loads: the column as wide as it is about to be, and the page. The words come only when it takes
 * longer than a second, or at once when they are `urgent`.
 */
export default function AppLoading({ message = 'shell.loading', urgent = false }: { message?: TranslationKey; urgent?: boolean }) {
  const { t } = useI18n();
  return (
    <div className="app-loading" role="status" aria-live="polite">
      <div className="app-loading__content" data-late={urgent ? undefined : true}>
        <div className="app-loading__mark" aria-hidden="true"><span>F</span></div>
        <span>{t(message)}</span>
      </div>
    </div>
  );
}
