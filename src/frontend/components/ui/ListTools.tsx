"use client";

import React from 'react';
import { MenuItem, Stack, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import MoreMenu, { type MoreMenuItem } from './MoreMenu';
import SearchField from './SearchField';
import { ForOneself } from '@/frontend/access/LookOnly';

export interface ListToolsProps<View extends string> {
  search: string;
  /** How many lines are left of the list. */
  found: number;
  onSearch: (search: string) => void;
  view: View;
  /** What the list shows and how it is grouped, as one choice. */
  views: readonly { key: View; label: string }[];
  onView: (view: View) => void;
  /** What can be done with the whole list. */
  more: MoreMenuItem[];
}

/** Stands above a list: search, one choice for what it shows, and the rest. */
export default function ListTools<View extends string>({ search, found, onSearch, view, views, onView, more }: ListToolsProps<View>) {
  const { t } = useI18n();
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', mb: 1.5 }}>
      <Stack direction="row" useFlexGap spacing={1} sx={{ flex: 1, minWidth: 0, flexWrap: 'wrap', alignItems: 'center' }}>
        <SearchField search={search} found={found} onSearch={onSearch} sx={{ flex: '1 1 152px', minWidth: 0 }} />
        <ForOneself>
          <TextField
            select
            size="small"
            value={view}
            onChange={(event) => onView(event.target.value as View)}
            slotProps={{ htmlInput: { 'aria-label': t('ui.list.show') } }}
            sx={{ flex: '0 1 auto', minWidth: 0 }}
          >
            {views.map(({ key, label }) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
          </TextField>
        </ForOneself>
      </Stack>
      <MoreMenu label={t('ui.list.more')} items={more} />
    </Stack>
  );
}
