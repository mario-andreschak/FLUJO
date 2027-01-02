'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Stack } from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import CopyToTeamButton from '@/frontend/components/shared/CopyToTeamButton';
import GroupedList from '@/frontend/components/shared/list/GroupedList';
import ItemMenu from '@/frontend/components/shared/list/ItemMenu';
import type { Move } from '@/frontend/components/shared/list/moves';
import { useChoosing } from '@/frontend/components/shared/list/useChoosing';
import { useListOrder } from '@/frontend/components/shared/list/useListOrder';
import { useListLook, useListView } from '@/frontend/components/shared/list/useListView';
import Spinner from '@/frontend/components/shared/Spinner';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import {
  EmptyState, ListAndDetails, MainButton, PageLayout, QuietButton, Said, Sheet, UndoToast, type MoreMenuItem,
} from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useFileDrop } from '@/frontend/hooks/useFileDrop';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { isMcpbFileName } from '@/frontend/services/mcp/bundles';
import { rowAfter } from '@/frontend/utils/rowAfter';
import { shippedAppOf } from '@/frontend/utils/shippedApps';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import { getMcpFormat, MCP_FORMATS, type McpFormatId } from '@/utils/mcp/mcpFormats';
import { collectFolders } from '@/utils/shared/cardGrouping';
import AddAppSheet from './add/AddAppSheet';
import { useMay, useNeedsToken } from '@/frontend/access/rights';
import AddFailed, { NEEDS_HOST_ACCESS } from './add/AddFailed';
import { appsIn } from './add/AddMenu';
import AppDetails from './AppDetails';
import { addressOf, appNamed, folderOf, machineOfApp, nameOfApp, runsHere, stateOf, type AppConfig } from './appFacts';
import AppRow from './AppRow';
import AppSetup from './AppSetup';
import AskedApps from './AskedApps';
import { appLens } from './appOrder';
import type { AppChanges } from './appsStore';
import ComputerPermissions from './ComputerPermissions';
import SaveNotices from './SaveNotices';
import { useAddingApps } from './useAddingApps';
import { useAppAddress } from './useAppAddress';
import { useAppDeletion } from './useAppDeletion';
import { useAppDrafts } from './useAppDrafts';
import { useAppLine } from './useAppLine';
import { useApps } from './useApps';
import { useWaitingBundles } from './useWaitingBundles';
import { reasonOf, reasonOfAll } from '@/frontend/utils/request';
import { configIn } from '@/utils/mcp/pastedSource';

function download(fileName: string, text: string) {
  const address = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: address, download: fileName }).click();
  URL.revokeObjectURL(address);
}

/** The apps agents use: the list on the left, the open one on the right. */
export default function AppsPage() {
  const { t, formatList } = useI18n();
  const address = useAppAddress();
  const { store, apps: known, statuses, areStatusesRead, starting, usage, newNames, isLoaded: isListRead, failure: whyNotRead, problems, gone, change } = useApps();
  const isLoaded = useDrawnTogether(isListRead, areStatusesRead && usage !== undefined);
  const load = store.loadAll;
  useAfterMachineChangeUndone('app', load);
  const lineOf = useAppLine();
  const [focusName, setFocusName] = useState<string>();
  const onFocused = useCallback(() => setFocusName(undefined), []);
  const drafts = useAppDrafts();
  const deletion = useAppDeletion({ nameOnceSaved: store.nameOnceSaved, save: store.flush, reload: load, onDelete: items => items.forEach(({ name }) => drafts.forget(name)), onBack: ([first]) => setFocusName(first) });
  const { leaving } = deletion;
  const apps = useMemo(() => known.filter(({ name }) => !leaving.has(name)), [known, leaving]);
  const [addedName, setAddedName] = useState<string>();
  const showAdded = (name: string) => {
    address.openApp(name);
    setFocusName(name);
    setAddedName(name);
  };
  const adding = useAddingApps({ load, onAdded: showAdded });
  const needsToken = useNeedsToken();
  const look = useListLook('apps');
  const order = useListOrder('apps');
  const { bundle, addBundles, forgetBundle } = useWaitingBundles();
  const [failed, setFailed] = useState<{ text: string; reason: string; notStarted?: string }>();
  const notStarted = appNamed(failed?.notStarted, apps, newNames);
  useResetOnChange(notStarted && statuses[notStarted.name]?.status, (now, before) => { if (before && now === 'connected') setFailed(undefined); });
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isComputerOpen, setIsComputerOpen] = useState(false);
  const [setupName, setSetupName] = useState<string>();
  const picker = useRef<HTMLInputElement>(null);

  const awayText = useAwayText(apps.map(machineOfApp));
  const stateOfApp = useCallback((app: AppConfig) => {
    const state = stateOf(app, statuses[app.name], starting.has(app.name));
    return state && { ...state, awayText: awayText(machineOfApp(app)) };
  }, [statuses, starting, awayText]);
  const lens = useMemo(() => appLens(t, {
    textsOf: app => {
      const shipped = shippedAppOf(app);
      return [addressOf(app), shipped ? t(`apps.shipped.${shipped}.about`) : undefined];
    },
    stateOf: stateOfApp,
    agentsOf: ({ name }) => usage && (usage[name]?.length ?? 0),
  }), [t, stateOfApp, usage]);
  const { rankOf: savedRankOf } = order;
  // A new name keeps the place the app had under its old one.
  const ranks = useMemo(() => new Map(apps.map(({ name, formerNames = [] }) => [name, Math.min(...[name, ...formerNames.map(former => former.name)].map(savedRankOf))])), [apps, savedRankOf]);
  const rankOf = useCallback((name: string) => ranks.get(name) ?? Infinity, [ranks]);
  const view = useListView({ look, items: apps, lens, rankOf });
  const { shown } = view;
  const folders = useMemo(() => collectFolders([...apps], folderOf), [apps]);

  const wanted = appNamed(address.openName, apps, newNames);
  // What is open beside the list stays open, with what was typed into it, while a new state, a new name or a search moves its row.
  const [last, setLast] = useState<{ name?: string; nextName?: string; visit: number }>({ visit: 0 });
  const lastOpened = appNamed(last.name, apps, newNames);
  const opened = wanted ?? lastOpened ?? appNamed(last.nextName, apps, newNames)
    ?? (shown.every(shippedAppOf) ? shown.find(app => shippedAppOf(app) === 'filesystem') : undefined) ?? shown[0];
  const nextName = rowAfter(shown, app => app === opened)?.name;
  if (opened?.name !== last.name || nextName !== last.nextName) setLast({ name: opened?.name, nextName, visit: opened === lastOpened ? last.visit : last.visit + 1 });
  const { followApp } = address;
  const newName = wanted?.name === address.openName ? undefined : wanted?.name;
  useEffect(() => { if (newName !== undefined) followApp(newName); }, [newName, followApp]);

  const takeFiles = async (files: readonly File[]) => {
    setFailed(undefined);
    addBundles(files.filter(({ name }) => isMcpbFileName(name)));
    const unread: { name: string; reason: unknown }[] = [];
    for (const file of files.filter(({ name }) => !isMcpbFileName(name))) {
      const found = await file.text().then(text => appsIn({ kind: 'config', text: configIn(text) ?? text }))
        .catch((reason: unknown) => { unread.push({ name: file.name, reason }); });
      if (found) await adding.add(found.apps, found.skipped).catch((error: unknown) => setFailed({ text: t('apps.add.failed'), reason: reasonOf(error) }));
    }
    if (unread.length) setFailed({
      text: t('apps.import.notUnderstood', { file: formatList(unread.map(({ name }) => name)) }),
      reason: reasonOfAll(unread.map(({ reason }) => reason)),
    });
  };
  const isFileOver = useFileDrop(files => void takeFiles(files));

  const newApp = appNamed(addedName, apps, newNames);
  const mayUseComputer = useMay('host');
  const mayStart = (app: AppConfig) => mayUseComputer || !runsHere(app) || app.isolation !== undefined;
  const restart = async (name: string) => {
    setFailed(undefined);
    const reason = await store.restart(name);
    if (reason !== undefined) setFailed({ text: t('apps.restartFailed'), reason, notStarted: name });
  };
  const install = async (name: string, kind: AppInstallation['kind']) => {
    const refusal = await store.startInstallation(name, kind);
    if (refusal) setFailed({ text: t('apps.install.failed'), reason: refusal.hostAccessRequired ? NEEDS_HOST_ACCESS : refusal.error });
  };
  const answerForPeople = async (name: string, answer: AppForPeopleAnswer) => {
    if (!await store.answerForPeople(name, answer)) setFailed({ text: t('apps.notSaved'), reason: '' });
  };
  const remove = (names: readonly string[]) => {
    const next = rowAfter(shown, ({ name }) => names.includes(name));
    setLast(({ visit }) => ({ name: next?.name, visit: visit + 1 }));
    setFocusName(next?.name);
    setAddedName(undefined);
    if (wanted && names.includes(wanted.name)) address.leave();
    void deletion.remove(apps.filter(({ name }) => names.includes(name)));
  };
  const saveTogether = async (name: string, changes: AppChanges) => (await store.saveTogether(name, changes)).problem;
  const switchAll = (names: readonly string[], isOn: boolean) => {
    names.forEach(name => store.change(name, { disabled: !isOn }));
    void store.flush();
  };
  const inSetup = appNamed(setupName, apps, newNames);
  const choosing = useChoosing({ shown: shown.map(({ name }) => name), openId: opened?.name, onOpen: address.openApp });
  const chosenApps = apps.filter(({ name }) => choosing.chosen?.has(name));
  const menuOf = (chosen: readonly AppConfig[]): MoreMenuItem[] => {
    const names = chosen.map(({ name }) => name);
    const [app, ...others] = chosen;
    const areAllStarred = chosen.every(({ favorite }) => favorite);
    return [
      ...(app && !others.length ? [{ key: 'settings', label: t('ui.list.allSettings'), onSelect: () => setSetupName(app.name), onlyLooks: true }] : []),
      ...(chosen.some(({ disabled }) => disabled) ? [{ key: 'on', label: t('apps.do.on'), onSelect: () => switchAll(names, true) }] : []),
      ...(chosen.some(({ disabled }) => !disabled) ? [{ key: 'off', label: t('apps.do.off'), onSelect: () => switchAll(names, false) }] : []),
      ...(!app || others.length || app.disabled || stateOfApp(app)?.kind === 'installing' || !mayStart(app) ? [] : [{ key: 'restart', label: t('apps.do.restart'), onSelect: () => void restart(app.name) }]),
      { key: 'star', label: t(areAllStarred ? 'ui.list.unstar' : 'ui.list.star'), onSelect: () => names.forEach(name => change(name, { favorite: !areAllStarred })) },
      { key: 'delete', label: t('ui.list.delete'), onSelect: () => remove(names) },
    ];
  };
  const move = (wanted: Move) => {
    const { ids, folder, near } = wanted;
    const filed = folder === undefined ? [] : apps.filter(app => ids.includes(app.name) && folderOf(app) !== folder);
    const putBack = near && order.move(view.ownIds(), wanted);
    filed.forEach(({ name }) => change(name, { folder }));
    return () => {
      putBack?.();
      filed.forEach(app => change(app.name, { folder: folderOf(app) }));
    };
  };
  const moving = { view, folders, onMove: move };
  const exportApps = (id: McpFormatId) => {
    const format = getMcpFormat(id);
    const list = chosenApps.length ? chosenApps : apps;
    download(format.fileName, JSON.stringify(format.export([...list], { proxyBaseUrl: window.location.origin, workspace: getSelectedWorkspace(), needsToken }), null, 2));
  };

  const usedBy = (app: AppConfig) => usage && (usage[app.name] ?? []);
  const lineOfApp = (app: AppConfig) => lineOf(statuses[app.name], usedBy(app));
  const missingName = wanted ? undefined : address.openName;
  const isMissing = missingName !== undefined && isLoaded && !leaving.has(missingName);
  const failure = failed ?? deletion.failed ?? (order.notSaved === undefined ? undefined : { text: t('apps.notSaved'), reason: reasonOf(order.notSaved) });
  const saveNotices = <SaveNotices apps={apps} problems={problems} onTryAgain={() => void store.saveRefusedAgain()} onForget={store.forgetRefused} />;
  const changing = (app: AppConfig) => ({
    app,
    status: statuses[app.name],
    state: stateOfApp(app),
    onChange: (changes: AppChanges) => change(app.name, changes),
    onSave: (changes: AppChanges) => saveTogether(app.name, changes),
    onRename: (name: string) => { setAddedName(undefined); return saveTogether(app.name, { name }); },
    onInstall: (kind: AppInstallation['kind']) => void install(app.name, kind),
  });
  const whatFailed = <AddFailed reason={failure?.reason} onClose={() => { setFailed(undefined); deletion.forgetFailure(); order.forgetNotSaved(); }}>{failure?.text}</AddFailed>;
  const sheetAt = bundle ?? address.addPage;
  const addButton = <MainButton data-tour="add-mcp-server" onClick={() => address.add()}>{t('apps.add')}</MainButton>;

  return (
    <PageLayout title={t('apps.title')} action={(apps.length > 0 || !isLoaded) && addButton} tour="mcp-overview">
      <Box>
        <WaitingValues of={['app']} />
        <Box aria-live="polite" sx={{ position: 'sticky', top: 'var(--page-top)', zIndex: 2, display: 'grid', gap: 1, '&:not(:empty)': { mb: 2 } }}>
          {isFileOver && <Alert severity="info">{t('apps.drop')}</Alert>}
          {gone && (
            <Alert severity="warning" onClose={store.forgetGone}>
              {t('apps.goneElsewhere', { name: nameOfApp(gone) })}
              <div><QuietButton onClick={() => setIsTrashOpen(true)}>{t('trash.recentlyDeleted')}</QuietButton></div>
            </Alert>
          )}
          {sheetAt === undefined && whatFailed}
          <AskedApps apps={apps} statuses={statuses} onAnswer={(name, answer) => void answerForPeople(name, answer)} />
          {saveNotices}
        </Box>
        {!isLoaded ? (
          whyNotRead ? <NotRead failure={whyNotRead} onTryAgain={load} /> : <Spinner />
        ) : apps.length === 0 && !isMissing ? <EmptyState title={t('apps.empty')} action={addButton} /> : (
          <ListAndDetails
            detailsOpen={wanted !== undefined || isMissing}
            suggested={opened !== undefined}
            onBack={address.close}
            list={(
              <>
                <GroupedList
                  {...moving}
                  choosing={choosing}
                  openId={isMissing ? undefined : opened?.name}
                  focusId={focusName}
                  onFocused={onFocused}
                  menuOf={menuOf}
                  more={[
                    { key: 'import', label: t('apps.import'), onSelect: () => picker.current?.click() },
                    ...MCP_FORMATS.map(({ id, label }) => ({ key: id, label: t('apps.export', { program: label }), onSelect: () => exportApps(id), onlyLooks: true })),
                    { key: 'computer', label: t('apps.computer'), onSelect: () => setIsComputerOpen(true), onlyLooks: true },
                    { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setIsTrashOpen(true), onlyLooks: true },
                  ]}
                >
                  {(app, row) => (
                    <AppRow
                      app={app}
                      line={lineOfApp(app)}
                      state={stateOfApp(app)}
                      isOpenToAll={statuses[app.name]?.people?.isOpen === true}
                      href={address.hrefOfApp(app.name)}
                      onInstall={() => void install(app.name, 'install')}
                      onSwitch={isOn => switchAll([app.name], isOn)}
                      {...row}
                    />
                  )}
                </GroupedList>
                {apps.every(shippedAppOf) && <QuietButton changes startIcon={<AddRounded />} onClick={() => address.add()}>{t('apps.connectMore')}</QuietButton>}
              </>
            )}
            details={isMissing ? <GoneHere key={missingName} kind="app" id={missingName} onBack={load} /> : opened && (
              <AppDetails
                key={last.visit}
                {...changing(opened)}
                onSetup={() => setSetupName(opened.name)}
                line={lineOfApp(opened)}
                usedBy={usedBy(opened)}
                tool={wanted && address.tool}
                menu={(
                  <Stack direction="row" sx={{ flexShrink: 0 }}>
                    <CopyToTeamButton kind="mcp-server" itemId={opened.name} itemName={nameOfApp(opened)} />
                    <ItemMenu {...moving} item={opened} name={nameOfApp(opened)} menuOf={menuOf} link={{ kind: 'mcp-server', id: opened.name }} />
                  </Stack>
                )}
                onTool={tool => address.openTool(opened.name, tool)}
                onSwitch={isOn => switchAll([opened.name], isOn)}
                onRestart={() => void restart(opened.name)}
                onWaitNoLonger={kind => void store.waitNoLonger(opened.name, kind)}
                onChooseFile={() => picker.current?.click()}
                onEndInstallation={() => void store.endInstallation(opened.name)}
                onOpenToAll={isOpen => void answerForPeople(opened.name, isOpen ? 'open' : 'close')}
                onLook={() => void store.look()}
                onComputer={() => setIsComputerOpen(true)}
                onRestored={() => void load()}
              />
            )}
          />
        )}
      </Box>
      <input
        ref={picker}
        hidden
        multiple
        type="file"
        accept=".mcpb,.dxt,.json,.toml,application/json"
        aria-label={t('apps.import')}
        onChange={event => {
          void takeFiles([...event.target.files ?? []]);
          event.target.value = '';
        }}
      />
      {inSetup && (
        <AppSetup
          {...changing(inSetup)}
          tool={address.openName === inSetup.name ? address.tool : undefined}
          note={Object.keys(problems).length > 0 && saveNotices}
          onTool={tool => address.openTool(inSetup.name, tool)}
          onClose={() => setSetupName(undefined)}
        />
      )}
      <AddAppSheet
        onChooseFile={() => picker.current?.click()}
        at={sheetAt}
        notice={whatFailed}
        onClose={bundle ? () => forgetBundle(bundle) : address.closeAdd}
        onAdd={adding.add}
        onMyself={() => address.add('myself')}
        onAdded={async name => { await load(); if (bundle) forgetBundle(bundle); showAdded(name); }}
        onOpen={address.openApp}
      />
      <Sheet open={isComputerOpen} title={t('apps.computer')} onClose={() => setIsComputerOpen(false)}><ComputerPermissions /></Sheet>
      <RecentlyDeletedDialog kind="mcp-server" open={isTrashOpen} onClose={() => { setIsTrashOpen(false); store.forgetGone(); }} onRestored={load} />
      <Said>{newApp && t('apps.isAdded', { name: nameOfApp(newApp) })}</Said>
      {deletion.question}
      <UndoToast
        items={[...deletion.toasts, ...adding.added.map(({ id, message, names }) => ({ id, message, onUndo: () => { adding.dismiss(id); remove(names); } }))]}
        onDismiss={id => { deletion.dismiss(id); adding.dismiss(id); }}
      />
    </PageLayout>
  );
}
