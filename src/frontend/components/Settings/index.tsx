"use client";

import React, { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { EmptyState, HeadSearch, PageHead, QuietButton, Section, Sought, SoughtText } from '@/frontend/components/ui';
import { SETTINGS_PAGE } from '@/frontend/components/ui/pageMargins';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { KnownAnswers, useReading } from '@/frontend/hooks/useReading';
import { useSearchOf, writeAddress } from '@/frontend/hooks/useSearchOf';
import { appNameOf, APPS, type App } from './AppsKeptReadySettings';
import { addressOf, GroupList, GroupSelect } from './GroupChoice';
import { placeOf, type GroupId, type SettingsPlace } from './places';
import { searchablePlaces } from './searchablePlaces';
import { findPlaces, matcherOf, soughtBy } from './searching';
import { SECTIONS } from './sections';
import { ForOneself } from '@/frontend/access/LookOnly';
import Needs from '@/frontend/access/Needs';

const BESIDE = '@container (min-width: 760px)';

/** What fits the query, under any group and in other parts of FLUJO, the best first. */
function useFound(query: string) {
  const { t, locale } = useI18n();
  const { value: apps } = useReading<App[]>(query ? APPS : null);
  return useMemo(() => {
    const places = searchablePlaces(t, locale, apps?.map(appNameOf));
    const { items, isNearest } = query ? findPlaces(query, places) : { items: [], isNearest: false };
    return {
      matches: matcherOf(query),
      isNearest,
      areLinksFirst: items.length > 0 && 'href' in items[0],
      sections: items.flatMap((item) => 'href' in item ? [] : SECTIONS.filter(({ id }) => id === item.id)),
      elsewhere: items.flatMap((item) => 'href' in item ? [item] : []),
    };
  }, [apps, query, t, locale]);
}

function Allowed({ isPersonal, needs, children }: Pick<SettingsPlace, 'isPersonal' | 'needs'> & { children: React.ReactElement }) {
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
  const isSought = useMemo(() => isSearching ? soughtBy(query) : undefined, [isSearching, query]);
  const links = elsewhere.length > 0 && (
    <Section title={t('settings.elsewhere')}>
      {elsewhere.map(({ id, title, href }) => (
        <Box key={id} sx={{ ml: -1.5 }}><QuietButton href={href}>{t(title)}</QuietButton></Box>
      ))}
    </Section>
  );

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
  const status = isLoading ? t('common.loading') : isSearching ? found.isNearest && found.sections.length ? t('settings.search.nearest') : tp('settings.search.found', shown.length + elsewhere.length) : undefined;
  const choice = { chosen: isSearching ? undefined : group, onChoose: choose };

  return (
    <Box sx={{ containerType: 'inline-size', ...SETTINGS_PAGE }}>
      <PageHead title={t('settings.title')} action={<HeadSearch label={t('settings.search')} typed={typed} onTyped={setTyped} says={status} />} />
      <Box sx={{ display: 'grid', gap: 2.5, mt: 2.5, minWidth: 0, [BESIDE]: { gridTemplateColumns: '208px minmax(0, 1fr)', gap: 0 } }}>
        <Box sx={{ display: 'none', [BESIDE]: { display: 'block', pr: 1.5, borderRight: 1, borderColor: 'divider' } }}>
          <Box sx={{ position: 'sticky', top: 'calc(var(--page-top) + 16px)' }}><GroupList {...choice} /></Box>
        </Box>
        <Box sx={{ [BESIDE]: { display: 'none' } }}><GroupSelect {...choice} /></Box>
        <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', alignContent: 'start', gap: 4, minWidth: 0, minHeight: 320, [BESIDE]: { pl: 4 } }}>
          {status && (isLoading || shown.length + elsewhere.length > 0) && <Typography aria-hidden color="textSecondary">{status}</Typography>}
          {found.areLinksFirst && links}
          <Sought value={isSought}>
            {!isLoading && shown.map(({ id, title, description, Component, isPersonal, needs }, at) => (
              <Section
                key={id}
                title={isSearching && at === 0 && !found.areLinksFirst && !found.isNearest ? <SoughtText>{t(title)}</SoughtText> : t(title)}
                description={description && t(description)}
                anchor={id}
              >
                <Allowed isPersonal={isPersonal} needs={needs}>
                  <Component open={isSearching || id === addressed} matches={isSearching ? found.matches : undefined} />
                </Allowed>
              </Section>
            ))}
          </Sought>
          {!found.areLinksFirst && links}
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
