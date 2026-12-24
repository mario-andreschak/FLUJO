"use client";

import React from 'react';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { InputAdornment, MenuItem, Stack, TextField } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import MoreMenu, { type MoreMenuItem } from './MoreMenu';

export interface ListToolsProps<View extends string> {
  search: string;
  onSearch: (search: string) => void;
  view: View;
  /** What the list shows and how it is grouped, as one choice. */
  views: readonly { key: View; label: string }[];
  onView: (view: View) => void;
  /** What can be done with the whole list. */
  more: MoreMenuItem[];
}

/** Stands above a list: search, one choice for what it shows, and the rest. */
export default function ListTools<View extends string>({ search, onSearch, view, views, onView, more }: ListToolsProps<View>) {
  const { t } = useI18n();
  return (
    <Stack direction="row" useFlexGap spacing={1} sx={{ flexWrap: 'wrap', alignItems: 'center', mb: 1.5 }}>
      <TextField
        size="small"
        type="search"
        value={search}
        placeholder={t('ui.list.search')}
        onChange={(event) => onSearch(event.target.value)}
        slotProps={{
          htmlInput: { 'aria-label': t('ui.list.search') },
          input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
        }}
        sx={{ flex: '1 1 180px', minWidth: 0 }}
      />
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
      <MoreMenu label={t('ui.list.more')} items={more} />
    </Stack>
  );
}
