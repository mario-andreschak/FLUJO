'use client';

import { useCallback, useState } from 'react';
import { AllowedForGood, permissionsAddress } from '@/frontend/components/approvals/AllowedForGood';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';
import type { PermissionsAnswer } from '@/shared/types/approval';
import { useChatStore } from '../../store/react';
import { Section } from '../pieces';
import { useServerCopy } from '../useServerCopy';

/** What the person allowed for good, as far as it counts in this chat. An answered card may have added something. */
export function AllowedHere({ chatId }: { chatId: string }) {
  const { t } = useI18n();
  const asked = useChatStore(({ matters }) => [...matters.values()].filter(({ chat }) => chat === chatId).length);
  const read = useCallback(() => request<PermissionsAnswer>(permissionsAddress(chatId)), [chatId]);
  const { value, reload } = useServerCopy(read, asked);
  const [isInUse, setInUse] = useState(false);
  if (!value || (value.permissions.length === 0 && !isInUse)) return null;
  const onChange = () => {
    setInUse(true);
    reload();
  };
  return (
    <Section title={t('approvals.allowedHere')}>
      <AllowedForGood chatId={chatId} permissions={value.permissions} onChange={onChange} />
    </Section>
  );
}
