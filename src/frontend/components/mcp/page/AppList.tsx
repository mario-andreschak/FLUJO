'use client';

import { useMemo, useRef } from 'react';
import { Box, Typography } from '@mui/material';
import { GrowingList } from '@/frontend/components/ui';
import { useFocusRow } from '@/frontend/hooks/useFocusRow';
import type { AppConfig, AppState } from './appFacts';
import type { AppSection } from './appOrder';
import AppRow from './AppRow';

type Entry = { heading: string } | { app: AppConfig };

export default function AppList({ sections, openName, focusName, onFocused, chosen, stateOf, isOpenToAll, lineOf, hrefOf, onSelect, onInstall }: {
  sections: readonly AppSection[];
  openName?: string;
  /** The row that gets the focus as soon as it is there. */
  focusName?: string;
  onFocused: () => void;
  /** Set while the person chooses several. */
  chosen?: ReadonlySet<string>;
  stateOf: (app: AppConfig) => AppState | undefined;
  isOpenToAll: (app: AppConfig) => boolean;
  lineOf: (app: AppConfig) => string;
  hrefOf: (app: AppConfig) => string;
  onSelect: (app: AppConfig) => void;
  onInstall: (app: AppConfig) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useFocusRow(list, { attribute: 'data-app-name', focusId: focusName, onFocused, shown: sections });
  const entries = useMemo<Entry[]>(() => sections.flatMap(({ title, apps }) => [
    ...(title === undefined ? [] : [{ heading: title }]),
    ...apps.map(app => ({ app })),
  ]), [sections]);
  return (
    <Box ref={list}>
      <GrowingList items={entries} atLeast={entries.findIndex(entry => 'app' in entry && entry.app.name === openName)}>
        {entry => 'heading' in entry ? (
          <li key={`heading:${entry.heading}`}>
            <Typography component="h2" variant="body2" color="textSecondary" sx={{ fontWeight: 570, px: 2, pt: 2, pb: 0.5, overflowWrap: 'anywhere' }}>
              {entry.heading}
            </Typography>
          </li>
        ) : (
          <AppRow
            key={entry.app.name}
            app={entry.app}
            line={lineOf(entry.app)}
            state={stateOf(entry.app)}
            isOpenToAll={isOpenToAll(entry.app)}
            href={hrefOf(entry.app)}
            isOpen={entry.app.name === openName}
            isChosen={chosen?.has(entry.app.name)}
            onSelect={() => onSelect(entry.app)}
            onInstall={() => onInstall(entry.app)}
          />
        )}
      </GrowingList>
    </Box>
  );
}
