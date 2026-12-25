'use client';

import { useState } from 'react';
import { Typography } from '@mui/material';
import { ItemRow, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';
import type { PermissionsAnswer, PermissionView } from '@/shared/types/approval';
import { whatIsAllowed } from './words';

export const permissionsAddress = (chatId?: string) =>
  chatId === undefined ? '/api/permissions' : `/api/permissions?${new URLSearchParams({ chat: chatId })}`;

/** What a person allowed for good, and the way back. With `chatId` it is what counts in this chat. */
export function AllowedForGood({ chatId, permissions, onChange }: {
  chatId?: string;
  permissions: readonly PermissionView[];
  onChange: (answer: PermissionsAnswer) => void;
}) {
  const { t } = useI18n();
  const [said, setSaid] = useState<'approvals.takenBack' | 'approvals.notTakenBack'>();

  const takeBack = async (id: string) => {
    setSaid(undefined);
    const address = permissionsAddress(chatId);
    try {
      onChange(await request<PermissionsAnswer>(`${address}${address.includes('?') ? '&' : '?'}${new URLSearchParams({ id })}`, 'DELETE'));
      setSaid('approvals.takenBack');
    } catch {
      setSaid('approvals.notTakenBack');
    }
  };

  const placeOf = ({ place }: PermissionView) => 'folder' in place
    ? t('approvals.inFolder', { place: place.folder })
    : t('approvals.inChat', { place: place.title });

  return (
    <>
      <LongList items={permissions} itemKey={({ id }) => id} label={t(chatId === undefined ? 'approvals.allowed' : 'approvals.allowedHere')}>
        {(given) => {
          const what = whatIsAllowed(t, given, given.app);
          const kind = t(`approvals.kind.${given.reason}`);
          return (
            <ItemRow
              primary={what}
              secondary={chatId === undefined ? `${kind}, ${placeOf(given)}` : kind}
              trailing={(
                <QuietButton size="small" aria-label={t('approvals.takeBackWhat', { what })} onClick={() => void takeBack(given.id)}>
                  {t('approvals.takeBack')}
                </QuietButton>
              )}
            />
          );
        }}
      </LongList>
      <Typography role={said === 'approvals.notTakenBack' ? 'alert' : 'status'} variant="body2" color={said === 'approvals.notTakenBack' ? 'error' : 'textSecondary'}>
        {said && t(said)}
      </Typography>
    </>
  );
}
