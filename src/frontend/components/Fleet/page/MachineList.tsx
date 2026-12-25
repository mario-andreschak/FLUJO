'use client';

import { Box, Typography } from '@mui/material';
import { GrowingList, ListTools, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import EntryRow, { type EntryRowProps } from './EntryRow';
import { SHOWN_PARTS, keyOf, openedOf, type Entry, type EntrySection, type ShownPart } from './machineOrder';
import type { Opened } from './useMachinesAddress';

type Line = { heading: Exclude<EntrySection['key'], 'machines'> } | { entry: Entry };

export interface MachineListProps extends Pick<EntryRowProps, 'thisMachine' | 'thisNote' | 'nameOf' | 'stateOf' | 'mattersOf'> {
  sections: readonly EntrySection[];
  /** The entry whose details stand beside the list. */
  openKey?: string;
  hrefOf: (opened: Opened) => string;
  onSelect: (opened: Opened) => void;
  /** Ids of machines, while several are chosen. */
  chosen?: ReadonlySet<string>;
  search: string;
  onSearch: (search: string) => void;
  show: ShownPart;
  onShow: (show: ShownPart) => void;
  more: MoreMenuItem[];
}

export default function MachineList({ sections, thisMachine, thisNote, nameOf, stateOf, mattersOf, openKey, hrefOf, onSelect, chosen, search, onSearch, show, onShow, more }: MachineListProps) {
  const { t } = useI18n();
  const lines = sections.flatMap(({ key, entries }): Line[] => [...(key === 'machines' ? [] : [{ heading: key }]), ...entries.map((entry) => ({ entry }))]);
  const openedIn = (line: Line) => ('entry' in line ? openedOf(line.entry, thisMachine.machineId) : undefined);
  const isOpen = (opened: Opened | undefined) => opened !== undefined && keyOf(opened) === openKey;
  return (
    <>
      <ListTools
        search={search}
        onSearch={onSearch}
        view={show}
        views={SHOWN_PARTS.map((key) => ({ key, label: t(`machines.show.${key}`) }))}
        onView={onShow}
        more={more}
      />
      {lines.length === 0 && <Typography color="textSecondary" sx={{ px: 1, py: 2 }}>{t(search ? 'ui.list.nothingFound' : show === 'outside' ? 'machines.none.outside' : 'machines.none.teams')}</Typography>}
      <Box sx={{ containerType: 'inline-size' }}>
        <GrowingList items={lines} atLeast={lines.findIndex((line) => isOpen(openedIn(line)))}>
          {(line) => {
            if ('heading' in line) {
              return (
                <li key={line.heading}>
                  <Typography component="h2" variant="body2" color="textSecondary" sx={{ fontWeight: 570, px: 1, pt: 2, pb: 0.5 }}>{t(`machines.section.${line.heading}`)}</Typography>
                </li>
              );
            }
            const opened = openedOf(line.entry, thisMachine.machineId);
            return (
              <li key={keyOf(opened)}>
                <EntryRow entry={line.entry} thisMachine={thisMachine} thisNote={thisNote} nameOf={nameOf} stateOf={stateOf} mattersOf={mattersOf} href={hrefOf(opened)} isOpen={isOpen(opened)} isChosen={chosen?.has(opened.id)} onSelect={() => onSelect(opened)} />
              </li>
            );
          }}
        </GrowingList>
      </Box>
    </>
  );
}
