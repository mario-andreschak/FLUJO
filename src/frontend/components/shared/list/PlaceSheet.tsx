"use client";

import { useMemo, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { ItemRow, LongList, SearchField, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { searched, type Lens } from './lens';

/** Puts things anywhere in the list in one step, however long the list is. */
export default function PlaceSheet<Item>({ items, all, lens: { idOf, nameOf, folderOf }, onPlace, onClose }: {
  items: readonly Item[];
  /** In the order they stand in. */
  all: readonly Item[];
  lens: Pick<Lens<Item>, 'idOf' | 'nameOf' | 'folderOf'>;
  /** Below this one. */
  onPlace: (target: Item) => void;
  onClose: () => void;
}) {
  const { t, tp } = useI18n();
  const [search, setSearch] = useState('');
  const found = useMemo(() => searched(all.filter(item => !items.includes(item)), search, item => [nameOf(item), folderOf(item)]), [all, items, search, nameOf, folderOf]);
  return (
    <Sheet open title={t('ui.list.place.title', { name: items.length === 1 ? nameOf(items[0]) : tp('ui.list.chosen', items.length) })} onClose={onClose}>
      <Stack spacing={2}>
        <Typography color="textSecondary">{t('ui.list.place.help')}</Typography>
        <SearchField search={search} found={found.length} onSearch={setSearch} />
        <LongList main key={search} items={found} itemKey={idOf}>
          {item => <ItemRow primary={nameOf(item)} secondary={folderOf(item)} onSelect={() => onPlace(item)} />}
        </LongList>
      </Stack>
    </Sheet>
  );
}
