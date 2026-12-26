"use client";

import React from 'react';
import Link from 'next/link';
import { Box, ListItemButton, MenuItem, Select } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { GROUPS, type GroupId } from './sections';
import { ForOneself } from '@/frontend/access/LookOnly';

export const addressOf = (group: GroupId) => `/settings?section=${group}`;

interface GroupChoiceProps {
  /** Nothing while the search shows sections of all groups. */
  chosen: GroupId | undefined;
  onChoose: (group: GroupId) => void;
}

const isPlainClick = (event: React.MouseEvent) => !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);

export function GroupList({ chosen, onChoose }: GroupChoiceProps) {
  const { t } = useI18n();
  return (
    <Box component="nav" aria-label={t('settings.groups')} sx={{ display: 'grid', gap: 0.25 }}>
      {GROUPS.map(({ id, title }) => (
        <ListItemButton
          key={id}
          component={Link}
          href={addressOf(id)}
          selected={id === chosen}
          aria-current={id === chosen ? 'page' : undefined}
          onClick={(event: React.MouseEvent) => {
            if (!isPlainClick(event)) return;
            event.preventDefault();
            onChoose(id);
          }}
          sx={{ px: 1.25, borderRadius: 1, overflowWrap: 'anywhere', color: id === chosen ? 'text.primary' : 'text.secondary', fontWeight: 570 }}
        >
          {t(title)}
        </ListItemButton>
      ))}
    </Box>
  );
}

/** The same choice where a list beside the settings has no room. */
export function GroupSelect({ chosen, onChoose }: GroupChoiceProps) {
  const { t } = useI18n();
  return (
    <ForOneself>
      <Select<GroupId | ''>
        fullWidth
        displayEmpty
        value={chosen ?? ''}
        onChange={({ target }) => { if (target.value) onChoose(target.value); }}
        SelectDisplayProps={{ 'aria-label': t('settings.groups') }}
        renderValue={(value) => t(GROUPS.find(({ id }) => id === value)?.title ?? 'settings.group.all')}
      >
        {GROUPS.map(({ id, title }) => <MenuItem key={id} value={id}>{t(title)}</MenuItem>)}
      </Select>
    </ForOneself>
  );
}
