'use client';

import type { ComponentProps } from 'react';
import { Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import AccountList from './AccountList';

export default function AccountsSheet({ isOpen, onClose, ...list }: ComponentProps<typeof AccountList> & { isOpen: boolean; onClose: () => void }) {
  const { t } = useI18n();
  return <Sheet open={isOpen} title={t('fleet.accounts.title')} onClose={onClose}><AccountList {...list} /></Sheet>;
}
