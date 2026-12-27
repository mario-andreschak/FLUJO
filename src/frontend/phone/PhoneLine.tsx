"use client";

import { QuietButton, QuietLine } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { isPhone } from './thisPhone';

/** Says once on each computer that FLUJO also works on a phone. Used or closed, it is gone. */
export function PhoneLine() {
  const { t } = useI18n();
  const isHere = useBrowserValue(isPhone, true);
  const [isSettled, setIsSettled] = useUiPreference('flujo-ui:phone-line-settled', false);
  if (isHere || isSettled) return null;
  return (
    <QuietLine onClose={() => setIsSettled(true)}>
      <QuietButton href="/phone" onClick={() => setIsSettled(true)}>{t('phone.title')}</QuietButton>
    </QuietLine>
  );
}
