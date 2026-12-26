"use client";

import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import SearchRounded from '@mui/icons-material/SearchRounded';
import { Box, InputAdornment, TextField, Typography } from '@mui/material';
import { EmptyState, PageHead, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { KnownAnswers, useReading } from '@/frontend/hooks/useReading';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { appNameOf, APPS, type App } from './AppsKeptReadySettings';
import { addressOf, GroupList, GroupSelect } from './GroupChoice';
import { matcherOf } from './searching';
import { ELSEWHERE, GROUPS, placeOf, SECTIONS, type GroupId, type SettingsSection } from './sections';
import { ForOneself } from '@/frontend/access/LookOnly';
import Needs from '@/frontend/access/Needs';

const BESIDE = '@container (min-width: 760px)';

/** What holds every word of the query, under any group and in other parts of FLUJO. */
function useFound(query: string) {
  const { t } = useI18n();
  const { value: apps } = useReading<App[]>(query ? APPS : null);
  return useMemo(() => {
    const matches = matcherOf(query);
    const appNames = apps?.map(appNameOf) ?? [];
    return {
      matches,
      sections: SECTIONS.filter(({ id, group, title, description, words, names = [] }) => {
        const keys = [GROUPS.find((one) => one.id === group)?.title, title, description, ...words].filter((key) => key !== undefined);
        return matches([...keys.map((key) => t(key)), ...names, ...(id === 'mcpStartup' ? appNames : [])].join(' '));
      }),
      elsewhere: ELSEWHERE.filter(({ title, words }) => matches(`${t(title)} ${t(words)}`)),
    };
  }, [apps, query, t]);
}

function Allowed({ isPersonal, needs, children }: Pick<SettingsSection, 'isPersonal' | 'needs'> & { children: React.ReactElement }) {
  if (isPersonal) return <ForOneself>{children}</ForOneself>;
  return needs ? <Needs right={needs}>{children}</Needs> : children;
}

export default function Settings() {
  const [known] = useState(() => new Map<string, unknown>());
  return <KnownAnswers value={known}><Groups /></KnownAnswers>;
}

const LEAVES = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;

/** Scrolls to the section and stays there while the ones above it are still being read, until the person does something. */
function stayAt(section: HTMLElement): () => void {
  const reading = new ResizeObserver(() => section.scrollIntoView());
  const leave = () => {
    reading.disconnect();
    LEAVES.forEach((act) => window.removeEventListener(act, leave));
  };
  LEAVES.forEach((act) => window.addEventListener(act, leave, { passive: true }));
  if (section.parentElement) reading.observe(section.parentElement);
  section.scrollIntoView();
  return leave;
}

function Groups() {
  const { t, tp } = useI18n();
  const { isLoading } = useStorage();
  const { group, section: addressed } = placeOf(useSearchOf('/settings').get('section'));
  const [typed, setTyped] = useState('');
  const query = useDeferredValue(typed.trim());
  const found = useFound(query);
  const isSearching = query !== '';
  const shown = isSearching ? found.sections : SECTIONS.filter((section) => section.group === group);
  const elsewhere = isSearching ? found.elsewhere : [];

  useEffect(() => {
    if (!addressed || isLoading) return;
    const section = document.getElementById(addressed);
    if (!section) return;
    section.focus({ preventScroll: true });
    return stayAt(section);
  }, [addressed, isLoading]);

  const choose = (next: GroupId) => {
    setTyped('');
    writeAddress('pushState', addressOf(next));
  };
  const choice = { chosen: isSearching ? undefined : group, onChoose: choose };

  return (
    <Box sx={{ containerType: 'inline-size', maxWidth: 1040, mx: 'auto', px: { xs: 2, sm: 3.5 }, py: { xs: 2, sm: 2.5 } }}>
      <PageHead
        title={t('settings.title')}
        action={(
          <ForOneself>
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
              sx={{ width: { xs: 'calc(100vw - 32px)', sm: 240 }, maxWidth: '100%' }}
            />
          </ForOneself>
        )}
      />
      <Box sx={{ display: 'grid', gap: 2.5, mt: 2.5, minWidth: 0, [BESIDE]: { gridTemplateColumns: '208px minmax(0, 1fr)', gap: 0 } }}>
        <Box sx={{ display: 'none', [BESIDE]: { display: 'block', pr: 1.5, borderRight: 1, borderColor: 'divider' } }}>
          <Box sx={{ position: 'sticky', top: 'calc(var(--page-top) + 16px)' }}><GroupList {...choice} /></Box>
        </Box>
        <Box sx={{ [BESIDE]: { display: 'none' } }}><GroupSelect {...choice} /></Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignContent: 'start', gap: 4, minWidth: 0, minHeight: 320, [BESIDE]: { pl: 4 } }}>
          <Typography role="status" color="textSecondary" sx={isLoading || (shown.length > 0 && isSearching) ? undefined : { position: 'absolute', clipPath: 'inset(50%)' }}>
            {isLoading ? t('common.loading') : isSearching ? tp('settings.search.found', shown.length) : ''}
          </Typography>
          {!isLoading && shown.map(({ id, title, description, Component, isPersonal, needs }) => (
            <Section key={id} title={t(title)} description={description && t(description)} anchor={id}>
              <Allowed isPersonal={isPersonal} needs={needs}>
                <Component open={isSearching || id === addressed} matches={isSearching ? found.matches : undefined} />
              </Allowed>
            </Section>
          ))}
          {elsewhere.length > 0 && (
            <Section title={t('settings.elsewhere')}>
              {elsewhere.map(({ id, title, href }) => (
                <Box key={id} sx={{ ml: -1.5 }}><QuietButton href={href}>{t(title)}</QuietButton></Box>
              ))}
            </Section>
          )}
          {shown.length + elsewhere.length === 0 && (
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
