'use client';

import { useMemo, useState } from 'react';
import { Typography } from '@mui/material';
import FolderAssignMenu from '@/frontend/components/shared/FolderAssignMenu';
import { GoneHere } from '@/frontend/components/trash/Gone';
import { ChosenBar, ListAndDetails, ListTools, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { whenText } from '@/frontend/utils/automationText';
import { collectFolders } from '@/utils/shared/cardGrouping';
import AutomationDetails from './AutomationDetails';
import AutomationList from './AutomationList';
import AutomationMenu from './AutomationMenu';
import { folderOf, LIST_VIEWS, sectionsOf, type ListView } from './automationOrder';
import type { Pause } from './NextStart';
import type { useAutomationAddress } from './useAutomationAddress';
import type { PageNames } from './useAutomationNames';
import type { AutomationChanges } from './useAutomations';
import type { OneChange } from './useChangeSeveral';

export interface ListTabProps {
  entries: readonly PlannedExecutionListEntry[];
  at: number;
  names: PageNames;
  address: ReturnType<typeof useAutomationAddress>;
  onChange: (ids: readonly string[], changes: AutomationChanges) => void;
  onChangeSeveral: (ids: readonly string[], change: OneChange) => void;
  onDelete: (ids: readonly string[]) => void;
  onClearStarts: (entry: PlannedExecutionListEntry) => void;
  onPause: Pause;
  onRecentlyDeleted: () => void;
  onRan: () => void;
  onRestored: () => unknown;
}

/** What can be done with all chosen ones. */
function ForChosen({ folders, onChange, onDelete }: { folders: string[]; onChange: (change: OneChange) => void; onDelete: () => void }) {
  const { t } = useI18n();
  const [folderAt, setFolderAt] = useState<HTMLElement | null>(null);
  return (
    <>
      <QuietButton changes onClick={() => onChange({ enabled: true })}>{t('automations.page.switchOn')}</QuietButton>
      <QuietButton changes onClick={() => onChange({ enabled: false })}>{t('automations.page.switchOff')}</QuietButton>
      <QuietButton changes onClick={() => onChange({ favorite: true })}>{t('ui.list.star')}</QuietButton>
      <QuietButton changes onClick={event => setFolderAt(event.currentTarget)}>{t('ui.list.folder')}</QuietButton>
      <QuietButton changes onClick={onDelete}>{t('ui.list.delete')}</QuietButton>
      <FolderAssignMenu
        anchorEl={folderAt}
        open={folderAt !== null}
        folders={folders}
        onClose={() => setFolderAt(null)}
        onAssign={folder => onChange({ folder: folder ?? '' })}
      />
    </>
  );
}

export default function ListTab({ entries, at, names, address, onChange, onChangeSeveral, onDelete, onClearStarts, onPause, onRecentlyDeleted, onRan, onRestored }: ListTabProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const [search, setSearch] = useState('');
  const [savedView, setView] = useWorkspaceUiPreference<ListView>('flujo-ui:automations:view', 'all');
  const view = LIST_VIEWS.includes(savedView) ? savedView : 'all';
  const [chosen, setChosen] = useState<ReadonlySet<string>>();

  const sections = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    const shown = wanted ? entries.filter(({ execution }) =>
      [execution.name, whenText(execution.trigger, i18n, names), names.runs(execution) ?? '', execution.prompt].some(text => text.toLowerCase().includes(wanted))) : entries;
    return sectionsOf(shown, view, {
      stateName: state => i18n.t(`automations.page.group.${state}`),
      startName: type => i18n.t(`automations.page.start.${type}`),
    });
  }, [entries, search, view, i18n, names]);
  const folders = useMemo(() => collectFolders([...entries], folderOf), [entries]);

  const wanted = entries.find(({ execution }) => execution.id === address.openId);
  /** Beside the list until the person chooses one. It stays the same one, wherever the next answer puts it in the list. */
  const [suggestedId, setSuggestedId] = useState<string>();
  const suggested = entries.find(({ execution }) => execution.id === suggestedId) ?? sections[0]?.entries[0];
  if (suggested?.execution.id !== suggestedId) setSuggestedId(suggested?.execution.id);
  useResetOnChange(`${view}:${search}`, () => setSuggestedId(undefined));
  const open = wanted ?? suggested;
  const goneId = wanted ? undefined : address.openId;
  const openId = goneId ? undefined : open?.execution.id;
  const select = (id: string) => {
    if (!chosen) return address.open(id);
    const next = new Set(chosen);
    if (!next.delete(id)) next.add(id);
    setChosen(next);
  };

  return (
    <ListAndDetails
      detailsOpen={wanted !== undefined || goneId !== undefined}
      suggested={open !== undefined}
      onBack={address.closeDetails}
      list={(
        <>
          <ListTools
            search={search}
            found={sections.reduce((count, section) => count + section.entries.length, 0)}
            onSearch={setSearch}
            view={view}
            views={LIST_VIEWS.map(key => ({ key, label: t(`automations.page.view.${key}`) }))}
            onView={setView}
            more={[
              { key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => setChosen(new Set()) },
              { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: onRecentlyDeleted, onlyLooks: true },
            ]}
          />
          {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t('ui.list.nothingFound')}</Typography>}
          <AutomationList
            key={view}
            sections={sections}
            at={at}
            names={names}
            openId={openId}
            chosen={chosen}
            hrefOf={address.hrefOfAutomation}
            onSelect={select}
          />
          {chosen && (
            <ChosenBar
              count={chosen.size}
              onAll={() => setChosen(new Set(sections.flatMap(section => section.entries.map(({ execution }) => execution.id))))}
              onDone={() => setChosen(undefined)}
            >
              <ForChosen
                folders={folders}
                onChange={change => onChangeSeveral([...chosen], change)}
                onDelete={() => { onDelete([...chosen]); setChosen(undefined); }}
              />
            </ChosenBar>
          )}
        </>
      )}
      details={goneId ? <GoneHere key={goneId} kind="automation" id={goneId} onBack={onRestored} /> : open && openId && (
        <AutomationDetails
          key={openId}
          entry={open}
          at={at}
          names={names}
          menu={(
            <AutomationMenu
              execution={open.execution}
              folders={folders}
              onChange={changes => onChange([openId], changes)}
              onDuplicate={() => address.add(openId)}
              onShowOnMap={() => address.showOnMap(openId)}
              onDelete={() => onDelete([openId])}
            />
          )}
          onEdit={() => address.edit(openId)}
          onSwitch={enabled => onChange([openId], { enabled })}
          onClearStarts={() => onClearStarts(open)}
          onPause={onPause}
          onTakeOver={() => onChange([openId], { enabled: open.execution.enabled })}
          onRan={onRan}
        />
      )}
    />
  );
}
