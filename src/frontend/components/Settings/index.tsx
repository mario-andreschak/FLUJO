"use client";

import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { Box, InputAdornment, TextField, Typography } from '@mui/material';
import { EmptyState, PageHead, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { wordSearch } from '@/frontend/utils/wordSearch';
import { addressOf, GroupList, GroupSelect } from './GroupChoice';
import { GROUPS, placeOf, SECTIONS, type GroupId, type SettingsSection } from './sections';

const BESIDE = '@container (min-width: 760px)';

const withoutAccents = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');

/** The sections that hold every word of the query, under any group. */
function useFound(query: string): readonly SettingsSection[] {
  const { t } = useI18n();
  return useMemo(() => {
    const matches = wordSearch(withoutAccents(query));
    return SECTIONS.filter(({ group, title, description, words }) => {
      const groupTitle = GROUPS.find(({ id }) => id === group)?.title;
      const keys = [groupTitle, title, description, ...words].filter((key) => key !== undefined);
      return matches(withoutAccents(keys.map((key) => t(key)).join(' ')));
    });
  }, [query, t]);
}

export default function Settings() {
  const { t, tp } = useI18n();
  const { group, section: addressed } = placeOf(useSearchParams().get('section'));
  const [typed, setTyped] = useState('');
  const query = useDeferredValue(typed.trim());
  const found = useFound(query);
  const isSearching = query !== '';
  const shown = isSearching ? found : SECTIONS.filter((section) => section.group === group);

  useEffect(() => {
    if (!addressed) return;
    const section = document.getElementById(addressed);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView();
  }, [addressed]);

  const choose = (next: GroupId) => {
    setTyped('');
    window.history.pushState(null, '', addressOf(next));
  };
  const choice = { chosen: isSearching ? undefined : group, onChoose: choose };

  return (
    <Box sx={{ containerType: 'inline-size', maxWidth: 1040, mx: 'auto', px: { xs: 2, sm: 3.5 }, py: { xs: 2, sm: 2.5 } }}>
      <PageHead
        title={t('settings.title')}
        action={(
          <TextField
            type="search"
            value={typed}
            onChange={({ target }) => setTyped(target.value)}
            onKeyDown={({ key }) => { if (key === 'Escape') setTyped(''); }}
            placeholder={t('settings.search')}
            slotProps={{
              htmlInput: { 'aria-label': t('settings.search') },
              input: { startAdornment: <InputAdornment position="start"><SearchRounded fontSize="small" /></InputAdornment> },
            }}
            sx={{ width: 240, maxWidth: '100%' }}
          />
        )}
      />
      <Box sx={{ display: 'grid', gap: 2.5, mt: 2.5, minWidth: 0, [BESIDE]: { gridTemplateColumns: '208px minmax(0, 1fr)', gap: 0 } }}>
        <Box sx={{ display: 'none', [BESIDE]: { display: 'block', pr: 1.5, borderRight: 1, borderColor: 'divider' } }}>
          <Box sx={{ position: 'sticky', top: 'calc(var(--app-bar-height, 0px) + 16px)' }}><GroupList {...choice} /></Box>
        </Box>
        <Box sx={{ [BESIDE]: { display: 'none' } }}><GroupSelect {...choice} /></Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignContent: 'start', gap: 4, minWidth: 0, minHeight: 320, [BESIDE]: { pl: 4 } }}>
          <Typography role="status" color="textSecondary" sx={isSearching && found.length > 0 ? undefined : { position: 'absolute', clipPath: 'inset(50%)' }}>
            {isSearching ? tp('settings.search.found', found.length) : ''}
          </Typography>
          {shown.map(({ id, title, description, Component }) => {
            const isOpen = isSearching || id === addressed;
            return (
              <Section key={`${id}/${isOpen}`} title={t(title)} description={description && t(description)} anchor={id}>
                <Component open={isOpen} />
              </Section>
            );
          })}
          {shown.length === 0 && (
            <EmptyState
              title={t('settings.search.nothing')}
              description={t('settings.search.nothingHelp')}
              action={<QuietButton onClick={() => setTyped('')}>{t('settings.search.clear')}</QuietButton>}
            />
          )}
        </Box>
      </Box>
    </Box>
  );
}
