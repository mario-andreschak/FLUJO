'use client';

import { useMemo, useState } from 'react';
import { Failed } from '@/frontend/chat/setup/Failed';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import ItemMenu from '@/frontend/components/shared/list/ItemMenu';
import type { Move } from '@/frontend/components/shared/list/moves';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListOrder } from '@/frontend/components/shared/list/useListOrder';
import { useListLook, useListView } from '@/frontend/components/shared/list/useListView';
import { GoneHere } from '@/frontend/components/trash/Gone';
import { ListAndDetails, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { whenText } from '@/frontend/utils/automationText';
import { reasonOf } from '@/frontend/utils/request';
import { collectFolders } from '@/utils/shared/cardGrouping';
import AutomationDetails from './AutomationDetails';
import { automationLens, folderOf } from './automationOrder';
import AutomationRow from './AutomationRow';
import { automationState } from './automationState';
import type { Pause } from './NextStart';
import { useRunNow } from './useRunNow';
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

export default function ListTab({ entries, at, names, address, onChange, onChangeSeveral, onDelete, onClearStarts, onPause, onRecentlyDeleted, onRan, onRestored }: ListTabProps) {
  const i18n = useI18n();
  const { t } = i18n;
  const look = useListLook('automations');
  const order = useListOrder('automations');
  const lens = useMemo(() => automationLens(t, {
    whenOf: ({ execution }) => whenText(execution.trigger, i18n, names),
    whomOf: ({ execution }) => names.runs(execution),
  }), [t, i18n, names]);
  const view = useListView({ look, items: entries, lens, rankOf: order.rankOf });
  const folders = useMemo(() => collectFolders([...entries], folderOf), [entries]);

  const wanted = entries.find(({ execution }) => execution.id === address.openId);
  /** Beside the list until the person chooses one. It stays the same one, wherever the next answer puts it in the list. */
  const [suggestedId, setSuggestedId] = useState<string>();
  const suggested = entries.find(({ execution }) => execution.id === suggestedId) ?? view.shown[0];
  if (suggested?.execution.id !== suggestedId) setSuggestedId(suggested?.execution.id);
  useResetOnChange(`${view.sort.key}:${view.group.key}:${JSON.stringify(look.picked)}:${look.search}`, () => setSuggestedId(undefined));
  const open = wanted ?? suggested;
  const goneId = wanted ? undefined : address.openId;
  const openId = goneId ? undefined : open?.execution.id;
  const choosing = useChoosing({ shown: view.shown.map(lens.idOf), openId, onOpen: address.open });
  const { run, notStarted } = useRunNow(onRan);
  const menuOf = (chosen: readonly PlannedExecutionListEntry[]): MoreMenuItem[] => {
    const ids = chosen.map(lens.idOf);
    const [one, ...others] = ids;
    const isOne = one !== undefined && others.length === 0;
    const areAllStarred = chosen.every(({ execution }) => execution.favorite);
    const change = (changes: OneChange) => isOne ? onChange(ids, changes) : onChangeSeveral(ids, changes);
    return [
      ...(isOne ? [
        { key: 'run', label: t('automations.page.runNow'), onSelect: () => void run(one) },
        { key: 'settings', label: t('ui.list.allSettings'), onSelect: () => address.edit(one) },
      ] : []),
      ...(chosen.some(({ execution }) => !execution.enabled) ? [{ key: 'on', label: t('automations.page.switchOn'), onSelect: () => change({ enabled: true }) }] : []),
      ...(chosen.some(({ execution }) => execution.enabled) ? [{ key: 'off', label: t('automations.page.switchOff'), onSelect: () => change({ enabled: false }) }] : []),
      { key: 'star', label: t(areAllStarred ? 'ui.list.unstar' : 'ui.list.star'), onSelect: () => change({ favorite: !areAllStarred }) },
      ...(isOne ? [
        { key: 'duplicate', label: t('ui.list.duplicate'), onSelect: () => address.add(one) },
        { key: 'map', label: t('automations.page.showOnMap'), onSelect: () => address.showOnMap(one), onlyLooks: true },
      ] : []),
      { key: 'delete', label: t('ui.list.delete'), onSelect: () => onDelete(ids) },
    ];
  };
  const move = (wanted: Move) => {
    const { ids, folder, near } = wanted;
    const filed = folder === undefined ? [] : entries.filter(entry => ids.includes(lens.idOf(entry)) && folderOf(entry) !== folder);
    const putBack = near && order.move(view.ownIds(), wanted);
    if (folder !== undefined && filed.length) onChange(filed.map(lens.idOf), { folder });
    return () => {
      putBack?.();
      Map.groupBy(filed, folderOf).forEach((same, before) => onChange(same.map(lens.idOf), { folder: before }));
    };
  };
  const moving = { view, folders, onMove: move };

  return (
    <ListAndDetails
      detailsOpen={wanted !== undefined || goneId !== undefined}
      suggested={open !== undefined}
      onBack={address.closeDetails}
      list={(
        <>
          <Failed reason={order.notSaved === undefined ? undefined : reasonOf(order.notSaved)} onClose={order.forgetNotSaved}>{t('automations.page.notMoved')}</Failed>
          {notStarted}
          <GroupedList
            {...moving}
            choosing={choosing}
            openId={openId}
            menuOf={menuOf}
            more={[{ key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: onRecentlyDeleted, onlyLooks: true }]}
          >
            {(entry, row) => (
              <AutomationRow
                execution={entry.execution}
                sentence={[whenText(entry.execution.trigger, i18n, names), names.runs(entry.execution)].filter(Boolean).join(' · ')}
                shown={automationState(entry, at, i18n, names)}
                missing={entry.missing}
                href={address.hrefOfAutomation(entry.execution.id)}
                onRun={() => void run(entry.execution.id)}
                onSwitch={enabled => onChange([entry.execution.id], { enabled })}
                {...row}
              />
            )}
          </GroupedList>
        </>
      )}
      details={goneId ? <GoneHere key={goneId} kind="automation" id={goneId} onBack={onRestored} /> : open && openId && (
        <AutomationDetails
          key={openId}
          entry={open}
          at={at}
          names={names}
          menu={(
            <ItemMenu {...moving} item={open} name={open.execution.name} menuOf={menuOf} link={{ kind: 'automation', id: openId }} />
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
