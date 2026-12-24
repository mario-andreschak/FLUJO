'use client';

import { useCallback, useMemo, useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { useLoaded } from '@/frontend/chat/setup/useLoaded';
import { useAfterMachineChangeUndone } from '@/frontend/components/MachineChanges/machineChanges';
import Spinner from '@/frontend/components/shared/Spinner';
import { RecentlyDeletedDialog } from '@/frontend/components/trash/TrashActions';
import { EmptyState, ListAndDetails, MainButton, PageHead, QuietButton, Sheet, UndoToast } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useUiPreference } from '@/frontend/hooks/useUiPreference';
import { flowService } from '@/frontend/services/flow';
import { isMcpbFileName } from '@/frontend/services/mcp/bundles';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import { getMcpFormat, type McpFormatId } from '@/utils/mcp/mcpFormats';
import { collectFolders } from '@/utils/shared/cardGrouping';
import { appUsage } from '@/utils/shared/whereUsed';
import AddAppSheet from './add/AddAppSheet';
import { appsIn } from './add/AddMenu';
import AppDetails from './AppDetails';
import { addressOf, folderOf, nameOfApp, stateOf, type AppConfig } from './appFacts';
import AppList from './AppList';
import AppMenu from './AppMenu';
import { APP_VIEWS, sectionsOf, type AppView } from './appOrder';
import type { AppChanges } from './appsStore';
import ComputerPermissions from './ComputerPermissions';
import { ChosenBar, ListTools } from './ListTools';
import { useAddingApps } from './useAddingApps';
import { useAppAddress } from './useAppAddress';
import { useAppDeletion } from './useAppDeletion';
import { useAppLine } from './useAppLine';
import { useApps } from './useApps';
import { useFileDrop } from './useFileDrop';

const loadFlows = () => flowService.loadFlows();

function download(fileName: string, text: string) {
  const address = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: address, download: fileName }).click();
  URL.revokeObjectURL(address);
}

/** The apps agents use: the list on the left, the open one on the right. */
export default function AppsPage() {
  const { t } = useI18n();
  const address = useAppAddress();
  const { apps, statuses, starting, isLoaded, loadFailed, problems, load, look, save, change, changeNow, restart } = useApps();
  useAfterMachineChangeUndone('app', load);
  const flows = useLoaded(loadFlows, 'flows');
  const lineOf = useAppLine();
  const deletion = useAppDeletion({ save, reload: load });
  const [search, setSearch] = useState('');
  const [savedView, setView] = useUiPreference<AppView>('flujo-ui:apps:view', 'folders');
  const view = APP_VIEWS.includes(savedView) ? savedView : 'folders';
  const [chosen, setChosen] = useState<ReadonlySet<string>>();
  const [bundle, setBundle] = useState<File>();
  const [failed, setFailed] = useState<string>();
  const [isTrashOpen, setIsTrashOpen] = useState(false);
  const [isComputerOpen, setIsComputerOpen] = useState(false);

  const stateOfApp = useCallback((app: AppConfig) => stateOf(app, statuses[app.name], starting.has(app.name)), [statuses, starting]);
  const sections = useMemo(() => {
    const words = search.trim().toLowerCase();
    const shown = words ? apps.filter(app => [nameOfApp(app), app.name, folderOf(app), addressOf(app) ?? ''].some(text => text.toLowerCase().includes(words))) : apps;
    return sectionsOf(shown, view, {
      stateOf: stateOfApp,
      stateTitle: group => t(`apps.group.${group}`),
      placeTitle: isHere => t(isHere ? 'apps.view.here' : 'apps.view.elsewhere'),
    });
  }, [apps, search, view, stateOfApp, t]);
  const usage = useMemo(() => flows.value && appUsage(flows.value), [flows.value]);
  const folders = useMemo(() => collectFolders([...apps], folderOf), [apps]);
  const open = (name: string) => { setBundle(undefined); address.openApp(name); };
  const adding = useAddingApps({ load, onAdded: open });

  const takeFile = async (file: File) => {
    if (isMcpbFileName(file.name)) { setBundle(file); return; }
    try {
      await adding.add((await appsIn({ kind: 'config', text: await file.text() })).apps);
    } catch {
      setFailed(t('apps.import.notUnderstood', { file: file.name }));
    }
  };
  const isFileOver = useFileDrop(file => void takeFile(file));

  if (!isLoaded) {
    if (!loadFailed) return <Spinner />;
    return <EmptyState title={t('apps.notLoaded')} action={<QuietButton onClick={() => void load()}>{t('common.tryAgain')}</QuietButton>} />;
  }

  const wanted = apps.find(({ name }) => name === address.openName);
  const opened = wanted ?? sections[0]?.apps[0];
  const isMissing = address.openName !== undefined && !wanted;
  const restartNow = async (name: string) => {
    const reason = await restart(name);
    if (reason) setFailed(`${t('apps.restartFailed')} ${reason}`);
  };
  const remove = (names: readonly string[]) => {
    if (address.openName && names.includes(address.openName)) address.close();
    void deletion.remove(apps.filter(({ name }) => names.includes(name)));
  };
  const changeAndFollow = async (name: string, changes: AppChanges) => {
    const { name: savedName, problem } = await changeNow(name, changes);
    if (savedName !== name) address.openApp(savedName);
    return problem;
  };
  const select = ({ name }: AppConfig) => {
    if (!chosen) { address.openApp(name); return; }
    const next = new Set(chosen);
    if (!next.delete(name)) next.add(name);
    setChosen(next);
  };
  const changeChosen = (changes: AppChanges) => chosen?.forEach(name => void change(name, changes));
  const exportApps = (id: McpFormatId) => {
    const format = getMcpFormat(id);
    download(format.fileName, JSON.stringify(format.export([...apps], { proxyBaseUrl: window.location.origin, workspace: getSelectedWorkspace() }), null, 2));
  };
  const usedBy = (app: AppConfig) => usage && (usage[app.name] ?? []);
  const lineOfApp = (app: AppConfig) => lineOf(statuses[app.name]?.toolCount, usedBy(app)?.length);
  const problemText = failed ?? deletion.failed ?? (isMissing ? t('magicLink.notFound') : undefined);
  const addButton = <MainButton data-tour="add-mcp-server" onClick={() => address.add()}>{t('apps.add')}</MainButton>;

  return (
    <>
      <PageHead title={t('apps.title')} description={t('apps.lead')} action={apps.length > 0 && addButton} />
      <Box sx={{ mt: 3 }}>
        {problemText && (
          <Alert severity="error" sx={{ mb: 2 }} onClose={() => { setFailed(undefined); deletion.forgetFailure(); if (isMissing) address.close(); }}>
            {problemText}
          </Alert>
        )}
        {apps.length === 0 ? <EmptyState title={t('apps.empty')} action={addButton} /> : (
          <ListAndDetails
            detailsOpen={wanted !== undefined}
            suggested={opened !== undefined}
            onBack={address.close}
            list={(
              <>
                <ListTools
                  search={search}
                  onSearch={setSearch}
                  view={view}
                  onView={setView}
                  onChooseSeveral={() => setChosen(new Set())}
                  onFile={file => void takeFile(file)}
                  onExport={exportApps}
                  onComputer={() => setIsComputerOpen(true)}
                  onRecentlyDeleted={() => setIsTrashOpen(true)}
                />
                {sections.length === 0 && <Typography color="textSecondary" sx={{ px: 2, py: 3 }}>{t('apps.nothingFound')}</Typography>}
                <AppList
                  key={`${view}:${search}`}
                  sections={sections}
                  openName={opened?.name}
                  chosen={chosen}
                  stateOf={stateOfApp}
                  lineOf={lineOfApp}
                  hrefOf={({ name }) => address.hrefOfApp(name)}
                  onSelect={select}
                />
                {chosen && (
                  <ChosenBar
                    count={chosen.size}
                    folders={folders}
                    onAll={() => setChosen(new Set(sections.flatMap(section => section.apps.map(({ name }) => name))))}
                    onSwitch={isOn => changeChosen({ disabled: !isOn })}
                    onStar={() => changeChosen({ favorite: true })}
                    onFolder={folder => changeChosen({ folder })}
                    onDelete={() => { remove([...chosen]); setChosen(undefined); }}
                    onDone={() => setChosen(undefined)}
                  />
                )}
              </>
            )}
            details={opened && (
              <AppDetails
                key={opened.name}
                app={opened}
                status={statuses[opened.name]}
                state={stateOfApp(opened)}
                line={lineOfApp(opened)}
                problem={problems[opened.name]}
                usedBy={usedBy(opened)}
                tool={wanted && address.tool}
                menu={(
                  <AppMenu
                    app={opened}
                    folders={folders}
                    actions={{
                      restart: opened.disabled ? undefined : () => void restartNow(opened.name),
                      star: () => void change(opened.name, { favorite: !opened.favorite }),
                      setFolder: folder => void change(opened.name, { folder }),
                      remove: () => remove([opened.name]),
                    }}
                  />
                )}
                onTool={tool => address.openTool(opened.name, tool)}
                onChange={changes => change(opened.name, changes)}
                onSave={changes => changeAndFollow(opened.name, changes)}
                onRename={name => void changeAndFollow(opened.name, { name })}
                onRestart={() => void restartNow(opened.name)}
                onLook={() => void look()}
                onComputer={() => setIsComputerOpen(true)}
                onRestored={() => void load()}
              />
            )}
          />
        )}
      </Box>
      <AddAppSheet
        at={bundle ?? address.addPage}
        onClose={() => { if (bundle) setBundle(undefined); else address.close(); }}
        onAdd={adding.add}
        onAdded={async name => { await load(); open(name); }}
        onOpen={open}
      />
      <Sheet open={isComputerOpen} title={t('apps.computer')} onClose={() => setIsComputerOpen(false)}><ComputerPermissions /></Sheet>
      <RecentlyDeletedDialog kind="mcp-server" open={isTrashOpen} onClose={() => setIsTrashOpen(false)} onRestored={load} />
      {isFileOver && (
        <Box role="status" sx={{ position: 'fixed', inset: 0, zIndex: 'tooltip', display: 'grid', placeItems: 'center', bgcolor: 'background.default', opacity: 0.92, pointerEvents: 'none' }}>
          <Typography variant="h2">{t('apps.drop')}</Typography>
        </Box>
      )}
      <UndoToast items={[...deletion.toasts, ...adding.toasts]} onDismiss={id => { deletion.dismiss(id); adding.dismiss(id); }} />
    </>
  );
}
