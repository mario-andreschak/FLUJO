import { useMemo, useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { ItemRow, LongList, SearchField, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Model } from '@/shared/types/model';
import { distinctModelNames } from '@/utils/shared/distinctNames';
import { folderOf, inOrder, nameOfModel } from './modelOrder';

/** Puts an AI anywhere in the list in one step, however long the list is. */
export default function MoveSheet({ model, models, onMove, onClose }: {
  model: Model;
  models: readonly Model[];
  /** Below this one. */
  onMove: (target: Model) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const names = useMemo(() => distinctModelNames(models), [models]);
  const others = useMemo(() => inOrder(models).flatMap(section => section.models).filter(({ id }) => id !== model.id), [models, model.id]);
  const words = search.trim().toLowerCase();
  const nameOf = (other: Model) => names.get(other.id) ?? nameOfModel(other);
  const found = others.filter(other => nameOf(other).toLowerCase().includes(words));
  return (
    <Sheet open title={t('aiModels.move.title', { name: nameOfModel(model) })} onClose={onClose}>
      <Stack spacing={2}>
        <Typography color="textSecondary">{t('aiModels.move.help')}</Typography>
        <SearchField search={search} found={found.length} onSearch={setSearch} />
        <LongList main key={words} items={found} itemKey={({ id }) => id}>
          {other => <ItemRow primary={nameOf(other)} secondary={folderOf(other)} onSelect={() => onMove(other)} />}
        </LongList>
      </Stack>
    </Sheet>
  );
}
