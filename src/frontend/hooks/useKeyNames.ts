"use client";

import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { isAppleDevice } from '@/frontend/utils/keyboard';
import { useBrowserValue } from './useBrowserValue';

const ON_APPLE: Readonly<Record<string, string>> = { Shift: '⇧', Ctrl: '⌘' };

/** Keys as they stand on the keyboard of this person: `Ctrl+Shift+O` is "Strg+Umschalt+O" in German, and "⇧⌘O" on a Mac. */
export function useKeyNames(): { nameOf: (keys: string) => string; withKeys: (name: string, keys: string) => string } {
  const { t } = useI18n();
  const isApple = useBrowserValue(isAppleDevice, false);
  const nameOf = useCallback((keys: string) => {
    const single = keys.split('+');
    if (isApple && single.length > 1) return [...single].sort((a, b) => Number(b === 'Shift') - Number(a === 'Shift')).map(key => ON_APPLE[key] ?? key).join('');
    const own: Readonly<Record<string, string>> = {
      Ctrl: t('keys.ctrl'), Shift: t('keys.shift'), Esc: t('keys.escape'), Enter: t('keys.enter'), Space: t('keys.space'), Delete: t('keys.delete'),
    };
    return single.map(key => own[key] ?? key).join('+');
  }, [isApple, t]);
  const withKeys = useCallback((name: string, keys: string) => t('keys.tip', { name, keys: nameOf(keys) }), [nameOf, t]);
  return { nameOf, withKeys };
}
