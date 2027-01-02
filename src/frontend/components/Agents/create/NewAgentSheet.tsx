'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Box } from '@mui/material';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Situation } from '@/frontend/chat/setup/useDoing';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { agentHref } from '@/frontend/components/AgentWithMemory/agentPlace';
import PackageInstallWizard from '@/frontend/components/Packages/PackageInstallWizard';
import { packageInFile, type PackageToInstall } from '@/frontend/components/Packages/packageToInstall';
import RegistryAccountSettings from '@/frontend/components/Packages/RegistryAccountSettings';
import { Fold, QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { rolesService } from '@/frontend/services/roles';
import type { PersonaCreationDraft, PublicRole } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import type { DeletedSummary, TrashEntry } from '@/shared/types/trash';
import { appLabel } from '../steps/editor';
import { toolsOfApp } from '../steps/forms/StepApps';
import type { AgentsNavigation, NewPage } from '../useAgentsAddress';
import DescribeAgent from './DescribeAgent';
import FindPackages from './FindPackages';
import InstalledPackages from './InstalledPackages';
import MakeMemoryAgent from './MakeMemoryAgent';
import { aiOfNewAgent, newAgent, type FirstStep } from './newAgent';
import TemplateDetails from './TemplateDetails';
import TemplateForm from './TemplateForm';
import TemplateList from './TemplateList';
import { useBuildAgent, type AgentWish, type Built } from './useBuildAgent';
import { useUnfinished } from './useUnfinished';

const NEW_TEMPLATE = 'new';
const readTemplates = () => rolesService.list(true).then(({ roles }) => roles);

export interface NewAgentSheetProps {
  navigation: AgentsNavigation;
  models: Model[] | undefined;
  apps: readonly MCPServerConfig[];
  unfinished: readonly PersonaCreationDraft[] | undefined;
  /** Another sheet stands in its place for a moment. What was typed stays. */
  isAway: boolean;
  /** The package that is shown before it is installed. */
  toInstall: PackageToInstall | undefined;
  onInstall: (item: PackageToInstall | undefined) => void;
  onConnectAi: () => void;
  /** Something new is there. */
  onChanged: () => void;
  /** This agent is new, and its page opens now. */
  onMade: (id: string) => void;
  /** An AI built an agent. The sheet may be closed by then. */
  onBuilt: (built: Built, isClosed: boolean) => void;
  onPackageRemoved: (name: string, deleted: DeletedSummary, onRestored: () => void) => void;
  onTemplateDeleted: (deleted: TrashEntry, onRestored: () => void) => void;
  /** Shows what of this kind was deleted, in the place of this sheet. */
  onRecentlyDeleted: (trash: { kind: string; onRestored: () => void }) => void;
}

/** All ways to a new agent, one page at a time: describe it, start empty, from a template, or install one. */
export default function NewAgentSheet(props: NewAgentSheetProps) {
  const { navigation, models, apps, unfinished, isAway, toInstall, onInstall, onConnectAi, onChanged } = props;
  const { t } = useI18n();
  const router = useRouter();
  const { creating, template: templateId } = navigation;
  const [page, setPage] = useState<NewPage>('agent');
  if (creating && creating !== page) setPage(creating);

  const [wish, setWish] = useState<Partial<AgentWish>>({});
  const [search, setSearch] = useState('');
  const [isEditing, setEditing] = useState(false);
  const comesFromSignIn = useSearchParams().has('registry_oauth');
  const [showsAccount, setShowsAccount] = useState(comesFromSignIn);
  const work = useUnfinished();
  const all = useReading(creating === 'template' || creating === 'memory' ? 'all' : null, readTemplates);
  const templates = useMemo(() => ({ ...all, value: all.value?.filter(({ archived }) => !archived) }), [all]);

  const showAgent = (id: string) => {
    onChanged();
    if (!creating) return;
    props.onMade(id);
    navigation.become(id);
  };
  const building = useBuildAgent(built => {
    setWish({});
    props.onBuilt(built, !creating);
    showAgent(built.agent.id);
  });

  const goesOn = unfinished?.find(({ id }) => id === navigation.unfinished);
  const { now, begin, goOn, leave } = work;
  useEffect(() => {
    if (!creating && now) leave();
    if (creating !== 'memory') return;
    if (goesOn && now?.id !== goesOn.id) goOn(goesOn);
    else if (!now && (!navigation.unfinished || unfinished)) begin(templateId);
  });

  const open = (next: NewPage, template?: string) => navigation.open({ creating: next, template });
  const readyAi = async () => aiOfNewAgent(models ?? await modelService.loadModels());
  const make = async (name: string, step: Omit<FirstStep, 'name'>) => {
    const agent = newAgent(name, { ...step, name: t('agentEdit.kind.process') });
    const saved = await flowService.addFlow(agent);
    if (!saved.success) throw new Error(saved.error);
    showAgent(agent.id);
  };
  const makeEmpty = async () => make(t('agents.untitled'), { model: await readyAi() });
  const makeFrom = async ({ name, prompt, suggestedApps }: PublicRole) => {
    const model = await readyAi();
    if (!model) return onConnectAi();
    const wanted = apps.filter(app => suggestedApps.some(({ mcpServerName }) => mcpServerName === app.name));
    await make(name, {
      model,
      instructions: prompt,
      apps: await Promise.all(wanted.map(async app => ({ server: app.name, name: appLabel(app), tools: await toolsOfApp(app.name) }))),
    });
  };
  const appName = (server: string) => {
    const app = apps.find(({ name }) => name === server);
    return app ? appLabel(app) : server;
  };

  const templatePage = (list: PublicRole[]) => {
    const template = list.find(({ id }) => id === templateId);
    if (templateId === NEW_TEMPLATE || (template && isEditing)) {
      return (
        <TemplateForm
          key={templateId}
          template={template}
          apps={apps}
          onSaved={saved => { void all.readAgain(); setEditing(false); navigation.change({ template: saved.id }); }}
        />
      );
    }
    if (!template) return <TemplateList all={list} onOpen={id => open('template', id)} onNew={() => open('template', NEW_TEMPLATE)} onChanged={all.readAgain} onRecentlyDeleted={() => props.onRecentlyDeleted({ kind: 'persona-role', onRestored: all.readAgain })} />;
    return (
      <TemplateDetails
        key={template.id}
        template={template}
        appName={appName}
        onUse={() => makeFrom(template)}
        onUseWithMemory={() => {
          work.change({ roleVersionId: template.currentVersionId });
          open('memory', template.currentVersionId);
        }}
        onEdit={() => setEditing(true)}
        onCopied={id => navigation.change({ template: id })}
        onChanged={all.readAgain}
        onDelete={async () => {
          props.onTemplateDeleted(await rolesService.remove(template.id), all.readAgain);
          void all.readAgain();
          navigation.close({ creating: 'template' });
        }}
      />
    );
  };

  const pages: Record<NewPage, () => ReactNode> = {
    agent: () => <DescribeAgent wish={wish} onWish={setWish} building={building} models={models} onConnectAi={onConnectAi} onEmpty={makeEmpty} onFile={file => void packageInFile(file).then(onInstall)} onOther={next => open(next)} />,
    template: () => <Loaded from={all} failed={t('agents.templates.notRead')}>{templatePage}</Loaded>,
    package: () => (
      <Box sx={{ display: 'grid', gap: 4 }}>
        <InstalledPackages onInstall={onInstall} onRemoved={props.onPackageRemoved} onRecentlyDeleted={readAgain => props.onRecentlyDeleted({ kind: 'package', onRestored: () => { onChanged(); readAgain(); } })} />
        <FindPackages search={search} onSearch={setSearch} onInstall={onInstall} />
        <Fold title={t('agents.package.account')} open={showsAccount} onToggle={setShowsAccount}><RegistryAccountSettings /></Fold>
      </Box>
    ),
    memory: () => now && (
      <MakeMemoryAgent
        payload={now.payload}
        isSaved={work.isSaved}
        templates={templates}
        models={models}
        appName={appName}
        onChange={work.change}
        onConnectAi={onConnectAi}
        onTemplates={() => open('template')}
        settle={work.settle}
        onMade={id => { work.finish(); onChanged(); router.push(agentHref(id, { tab: 'overview' })); }}
      />
    ),
  };
  const template = all.value?.find(({ id }) => id === templateId);
  const title = page === 'template' && templateId === NEW_TEMPLATE ? t('agents.templates.new')
    : page === 'template' && template ? template.name : t(page === 'agent' ? 'agents.new' : `agents.new.${page}`);
  const isFirst = page === 'agent';

  return (
    <>
      <Sheet open={creating !== undefined && !isAway && !toInstall} title={title} onClose={() => { setEditing(false); navigation.closeSheet(); }}>
        <Situation value={`${page}:${templateId ?? ''}`}>
          {!isFirst && (
            <QuietButton startIcon={<ArrowBackRounded />} onClick={() => {
              if (isEditing) setEditing(false);
              else navigation.close({ creating: page === 'template' && templateId ? 'template' : 'agent' });
            }} sx={{ mb: 1.5, ml: -1 }}>{t('ui.back')}</QuietButton>
          )}
          {pages[page]()}
        </Situation>
      </Sheet>
      {toInstall && (
        <PackageInstallWizard
          key={JSON.stringify(toInstall)}
          update={toInstall.isUpdate}
          from={toInstall.from}
          packageName={toInstall.name}
          version={toInstall.version}
          onClose={() => onInstall(undefined)}
          onInstalled={onChanged}
          onShow={id => { onInstall(undefined); showAgent(id); if (!creating) navigation.open({ agent: id, isPage: true }); }}
        />
      )}
    </>
  );
}
