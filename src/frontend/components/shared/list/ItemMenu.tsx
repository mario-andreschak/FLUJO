"use client";

import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import { MoreMenu, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { copyText } from '@/frontend/utils/copyText';
import { magicLinkUrl, type MagicLinkTarget } from '@/frontend/utils/magicLink';
import { useMoving, type MovingProps } from './useMoving';

const COPIED_MS = 4_000;

/** The three dots of an opened thing: the same choices as in the list, and its link. */
export default function ItemMenu<Item>({ item, name, menuOf, link, ...moving }: MovingProps<Item> & {
  item: Item;
  name: string;
  menuOf: (items: readonly Item[]) => MoreMenuItem[];
  link?: MagicLinkTarget;
}) {
  const { t } = useI18n();
  const { entriesOf, windows } = useMoving(moving);
  const [copied, setCopied] = useState<boolean>();
  useTimeout(() => setCopied(undefined), copied === undefined ? null : COPIED_MS);
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }}>
      <MoreMenu
        label={t('ui.list.moreFor', { name })}
        items={[
          ...menuOf([item]),
          ...entriesOf([item]),
          ...(link ? [{ key: 'link', label: t('magicLink.copy'), onSelect: () => void copyText(magicLinkUrl(link)).then(setCopied), onlyLooks: true }] : []),
        ]}
      />
      <Typography role="status" variant="body2" color="textSecondary">{copied !== undefined && t(copied ? 'magicLink.copied' : 'magicLink.copyFailed')}</Typography>
      {windows}
    </Box>
  );
}
