'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import Spinner from '@/frontend/components/shared/Spinner';
import WaitingValues from '@/frontend/components/shared/values/WaitingValues';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import {
  ChosenBar, EmptyState, ListAndDetails, ListTools, MainButton, PageLayout, QuietButton, Said, Sheet, UndoToast,
} from '@/frontend/components/ui';
import { GoneHere } from '@/frontend/components/trash/Gone';
import NotRead from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDrawnTogether } from '@/frontend/hooks/useDrawnTogether';
import { useFileDrop } from '@/frontend/hooks/useFileDrop';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { isMcpbFileName } from '@/frontend/services/mcp/bundles';
import { rowAfter } from '@/frontend/utils/rowAfter';
import { shippedAppOf } from '@/frontend/utils/shippedApps';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import type { AppInstallation } from '@/shared/types/mcp/appInstallation';
import type { AppForPeopleAnswer } from '@/shared/types/mcp/appUse';
import { getMcpFormat, MCP_FORMATS, type McpFormatId } from '@/utils/mcp/mcpFormats';
import { collectFolders } from '@/utils/shared/cardGrouping';
import AddAppSheet from './add/AddAppSheet';
import { useMay } from '@/frontend/access/rights';
import AddFailed, { NEEDS_HOST_ACCESS } from './add/AddFailed';
import { appsIn } from './add/AddMenu';
import AppDetails from './AppDetails';
import { addressOf, appNamed, folderOf, machineOfApp, nameOfApp, runsHere, stateOf, type AppConfig } from './appFacts';
import AppList from './AppList';
import AppMenu from './AppMenu';
import AskedApps from './AskedApps';
import { APP_VIEWS, sectionsOf, type AppView } from './appOrder';
import type { AppChanges } from './appsStore';
import ComputerPermissions from './ComputerPermissions';
import ForChosen from './ForChosen';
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
  const [search, setSearch] = useState('');
  const [savedView, setView] = useUiPreference<AppView>('flujo-ui:apps:view', 'folders');
  const view = APP_VIEWS.includes(savedView) ? savedView : 'folders';
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const { bundle, addBundles, forgetBundle } = useWaitingBundles();
  const [failed, setFailed] = useState<{ text: string; reason: string; notStarted?: string }>();
  const notStarted = appNamed(failed?.notStarted, apps, newNames);
  useResetOnChange(notStarted && statuses[notStarted.name]?.status, (now, before) => { if (before && now === 'connected') setFailed(undefined); });
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isComputerOpen, setIsComputerOpen] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const awayText = useAwayText(apps.map(machineOfApp));
  const stateOfApp = useCallback((app: AppConfig) => {
    const state = stateOf(app, statuses[app.name], starting.has(app.name));
    return state && { ...state, awayText: awayText(machineOfApp(app)) };
  }, [statuses, starting, awayText]);
  const sections = useMemo(() => {
    const words = search.trim().toLowerCase();
    const textsOf = (app: AppConfig) => {
      const shipped = shippedAppOf(app);
      return [nameOfApp(app), app.name, folderOf(app), addressOf(app) ?? '', shipped ? t(`apps.shipped.${shipped}.about`) : ''];
    };
    const shown = words ? apps.filter(app => textsOf(app).some(text => text.toLowerCase().includes(words))) : apps;
    return sectionsOf(shown, view, {
      stateOf: stateOfApp,
      stateTitle: group => t(`apps.group.${group}`),
      placeTitle: isHere => t(isHere ? 'apps.view.here' : 'apps.view.elsewhere'),
    });
  }, [apps, search, view, stateOfApp, t]);
  const shown = useMemo(() => sections.flatMap(section => section.apps), [sections]);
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
  const choose = (next: ReadonlySet<string> | undefined) => {
    setChosen(next);
    setFocusName((shown.find(app => app === opened) ?? shown[0])?.name);
  };
  const select = ({ name }: AppConfig) => {
    if (!chosen) { address.openApp(name); return; }
    const next = new Set(chosen);
    if (!next.delete(name)) next.add(name);
    setChosen(next);
  };
  const chosenApps = apps.filter(({ name }) => chosen?.has(name));
  const chosenNames = chosenApps.map(({ name }) => name);
  const exportApps = (id: McpFormatId) => {
    const format = getMcpFormat(id);
    const list = chosenApps.length ? chosenApps : apps;
    download(format.fileName, JSON.stringify(format.export([...list], { proxyBaseUrl: window.location.origin, workspace: getSelectedWorkspace() }), null, 2));
  };

  const usedBy = (app: AppConfig) => usage && (usage[app.name] ?? []);
  const lineOfApp = (app: AppConfig) => lineOf(statuses[app.name], usedBy(app));
  const missingName = wanted ? undefined : address.openName;
  const isMissing = missingName !== undefined && isLoaded && !leaving.has(missingName);
  const failure = failed ?? deletion.failed;
  const whatFailed = <AddFailed reason={failure?.reason} onClose={() => { setFailed(undefined); deletion.forgetFailure(); }}>{failure?.text}</AddFailed>;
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
          <SaveNotices apps={apps} problems={problems} onTryAgain={() => void store.saveRefusedAgain()} onForget={store.forgetRefused} />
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
                <ListTools
                  search={search}
                  found={shown.length}
                  onSearch={setSearch}
                  view={view}
                  views={APP_VIEWS.map(key => ({ key, label: t(`apps.view.${key}`) }))}
                  onView={setView}
                  more={[
                    { key: 'several', label: t('ui.list.chooseSeveral'), onSelect: () => choose(new Set()) },
                    { key: 'import', label: t('apps.import'), onSelect: () => picker.current?.click() },
                    ...MCP_FORMATS.map(({ id, label }) => ({ key: id, label: t('apps.export', { program: label }), onSelect: () => exportApps(id), onlyLooks: true })),
                    { key: 'computer', label: t('apps.computer'), onSelect: () => setIsComputerOpen(true), onlyLooks: true },
                    { key: 'deleted', label: t('trash.recentlyDeleted'), onSelect: () => setIsTrashOpen(true), onlyLooks: true },
                  ]}
                />
                {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t('apps.nothingFound')}</Typography>}
                <AppList
                  key={view}
                  sections={sections}
                  openName={isMissing ? undefined : opened?.name}
                  focusName={focusName}
                  onFocused={onFocused}
                  chosen={chosen}
                  stateOf={stateOfApp}
                  isOpenToAll={({ name }) => statuses[name]?.people?.isOpen === true}
                  lineOf={lineOfApp}
                  hrefOf={({ name }) => address.hrefOfApp(name)}
                  onSelect={select}
                  onInstall={({ name }) => void install(name, 'install')}
                />
                {chosen && (
                  <ChosenBar
                    count={chosenApps.length}
                    onAll={shown.every(({ name }) => chosen.has(name)) ? undefined : () => setChosen(new Set([...chosen, ...shown.map(({ name }) => name)]))}
                    onDone={() => choose(undefined)}
                  >
                    <ForChosen
                      apps={chosenApps}
                      folders={folders}
                      onSwitch={isOn => switchAll(chosenNames, isOn)}
                      onChange={changes => chosenNames.forEach(name => change(name, changes))}
                      onDelete={() => { remove(chosenNames); setChosen(undefined); }}
                    />
                  </ChosenBar>
                )}
              </>
            )}
            details={isMissing ? <GoneHere key={missingName} kind="app" id={missingName} onBack={load} /> : opened && (
              <AppDetails
                key={last.visit}
                app={opened}
                status={statuses[opened.name]}
                state={stateOfApp(opened)}
                line={lineOfApp(opened)}
                usedBy={usedBy(opened)}
                tool={wanted && address.tool}
                menu={(
                  <AppMenu
                    app={opened}
                    folders={folders}
                    actions={{
                      restart: opened.disabled || stateOfApp(opened)?.kind === 'installing' || !mayStart(opened) ? undefined : () => void restart(opened.name),
                      star: () => change(opened.name, { favorite: !opened.favorite }),
                      setFolder: folder => change(opened.name, { folder: folder ?? '' }),
                      remove: () => remove([opened.name]),
                    }}
                  />
                )}
                onTool={tool => address.openTool(opened.name, tool)}
                onSwitch={isOn => switchAll([opened.name], isOn)}
                onChange={changes => change(opened.name, changes)}
                onSave={changes => saveTogether(opened.name, changes)}
                onRename={name => { setAddedName(undefined); return saveTogether(opened.name, { name }); }}
                onRestart={() => void restart(opened.name)}
                onInstall={kind => void install(opened.name, kind)}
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
        accept=".mcpb,.dxt,.json,application/json"
        aria-label={t('apps.import')}
        onChange={event => {
          void takeFiles([...event.target.files ?? []]);
          event.target.value = '';
        }}
      />
      <AddAppSheet
        onChooseFile={() => picker.current?.click()}
        at={sheetAt}
        notice={whatFailed}
        onClose={bundle ? () => forgetBundle(bundle) : address.closeAdd}
        onAdd={adding.add}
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
