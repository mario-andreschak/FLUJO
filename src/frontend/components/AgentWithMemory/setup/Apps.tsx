"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { appNamed, isInTrouble, nameOfApp, stateOf, type AppConfig } from '@/frontend/components/mcp/page/appFacts';
import { useApps } from '@/frontend/components/mcp/page/useApps';
import { useWhyBroken } from '@/frontend/components/mcp/page/useWhyBroken';
import type { McpDiscoveredApp } from '@/frontend/components/mcp/useMcpAppsDiscovery';
import { Field, Found, ItemRow, LongList, MoreMenu, QuietButton, Section, Sheet, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { writeAddress } from '@/frontend/hooks/useSearchOf';
import { personasService, type PersonaAppChange, type PersonaAppChoice } from '@/frontend/services/personas';
import { emitLaunchGlobalMcpApp } from '@/frontend/utils/quickActions';
import { wordSearch } from '@/utils/shared/wordSearch';
import { withWorkspaceUrl } from '@/frontend/utils/workspaceSelection';
import type { PersonaAppGrant } from '@/shared/types/enduringAgent';
import { useAgentPage } from '../AgentContext';
import AppTools from './AppTools';

const appChoice = ({ mcpServerName, enabledTools, toolParameterPresets }: PersonaAppGrant): PersonaAppChoice => (
  { mcpServerName, enabledTools, toolParameterPresets }
);

function AppChoices({ apps, checking, isBroken, onChoose }: {
  apps: readonly AppConfig[];
  checking: boolean;
  isBroken: (app: AppConfig) => boolean;
  onChoose: (app: AppConfig) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const matches = wordSearch(query);
  const found = apps.filter((app) => matches(`${nameOfApp(app)} ${app.name}`));
  return (
    <Stack spacing={2}>
      <Field autoFocus type="search" label={t('agentPage.apps.search')} value={query} onChange={({ target }) => setQuery(target.value)} />
      <Found search={query} count={found.length} />
      {found.length > 0 ? (
        <LongList items={found} itemKey={({ name }) => name}>
          {(app) => (
            <ItemRow
              onSelect={() => onChoose(app)}
              primary={nameOfApp(app)}
              secondary={isBroken(app) ? <StatusLabel state="failed" label={t('agentPage.apps.notWorking')} /> : undefined}
            />
          )}
        </LongList>
      ) : (
        <Typography role="status" color="textSecondary">{t(checking ? 'agentPage.apps.checking' : 'agentPage.apps.noOther')}</Typography>
      )}
      <QuietButton sx={{ alignSelf: 'flex-start' }} href={withWorkspaceUrl('/mcp')}>{t('agentPage.apps.manage')}</QuietButton>
    </Stack>
  );
}

export default function Apps({ opened }: { opened?: string }) {
  const { t, tp } = useI18n();
  const { id, detail, act, hrefTo } = useAgentPage();
  const whyBroken = useWhyBroken();
  const { store, apps, statuses, starting, newNames, isLoaded } = useApps();
  /** 'new', or the id of the app another one takes the place of. */
  const [choosing, setChoosing] = useState<string | null>(null);
  const openTools = (grantId: string) => writeAddress('pushState', hrefTo({ tab: 'setup', section: grantId }));
  const grants = detail.appGrants;
  const usable = apps.filter((app) => !app.disabled);
  const appOf = (grant?: PersonaAppGrant) => appNamed(grant?.mcpServerName, usable, newNames);
  const stateNow = (app: AppConfig) => stateOf(app, statuses[app.name], starting.has(app.name));
  const granted = new Set(grants.map((grant) => appOf(grant)?.name));
  const configured = grants.find((grant) => grant.id === opened);

  const setApp = (grantId: string, app: PersonaAppChange) => personasService.changeApp(id, grantId, app);
  const choose = (app: AppConfig) => {
    const replaced = grants.find((grant) => grant.id === choosing);
    setChoosing(null);
    void (replaced
      ? act(() => setApp(replaced.id, { mcpServerName: app.name }), {
        message: t('agentPage.setup.changedNote'),
        run: () => setApp(replaced.id, appChoice(replaced)),
      })
      : act(() => personasService.grantApp(id, { mcpServerName: app.name })));
  };
  const remove = (grant: PersonaAppGrant, name: string) => act(() => personasService.revokeApp(id, grant.id), {
    message: t('agentPage.removedNote', { name }),
    run: () => personasService.grantApp(id, appChoice(grant)),
  });
  const open = (grant: PersonaAppGrant, { name, uri }: McpDiscoveredApp) => act(async () => {
    const app = await personasService.authorizeAppLaunch(id, grant.id, uri);
    emitLaunchGlobalMcpApp({ serverName: app.mcpServerName, name, uri: app.uri });
  });

  return (
    <Section
      title={t('agentPage.apps')}
      description={t('agentPage.apps.help')}
      anchor="apps"
      action={<QuietButton changes onClick={() => setChoosing('new')}>{t('agentPage.apps.add')}</QuietButton>}
    >
      {grants.length === 0 ? <Typography color="textSecondary">{t('agentPage.can.noApps')}</Typography> : (
        <LongList items={grants} itemKey={(grant) => grant.id}>
          {(grant) => {
            const app = appOf(grant);
            const state = app && stateNow(app);
            const name = app ? nameOfApp(app) : grant.mcpServerName;
            const works = app !== undefined && !isInTrouble(state);
            const tools = grant.enabledTools ? tp('agentPage.apps.someTools', grant.enabledTools.length) : t('agentPage.apps.allTools');
            return (
              <ItemRow
                {...(works ? { onSelect: () => openTools(grant.id) } : {})}
                primary={name}
                secondary={works ? tools : !app && !isLoaded ? t('agentPage.apps.checking') : (
                  <StatusLabel
                    state="failed"
                    label={t('agentPage.apps.notWorking')}
                    detail={!app ? t('agentPage.apps.gone') : state?.kind === 'broken' ? whyBroken(app!, state).text : undefined}
                  />
                )}
                trailing={(
                  <>
                    {state?.kind === 'broken' && <QuietButton size="small" onClick={() => void store.restart(app!.name)}>{t('ui.tryAgain')}</QuietButton>}
                    <MoreMenu
                      label={t('agentPage.more', { name })}
                      items={[
                        ...(works ? [{ key: 'tools', label: t('agentPage.apps.tools'), onSelect: () => openTools(grant.id), onlyLooks: true }] : []),
                        { key: 'switch', label: t('agentPage.apps.switch'), onSelect: () => setChoosing(grant.id) },
                        { key: 'settings', label: t('agentPage.apps.manage'), href: withWorkspaceUrl('/mcp') },
                        { key: 'remove', label: t('agentPage.remove'), onSelect: () => void remove(grant, name) },
                      ]}
                    />
                  </>
                )}
              />
            );
          }}
        </LongList>
      )}
      <Sheet open={choosing !== null} title={t(choosing === 'new' ? 'agentPage.apps.add' : 'agentPage.apps.switch')} onClose={() => setChoosing(null)}>
        <AppChoices
          apps={usable.filter(({ name }) => !granted.has(name))}
          checking={!isLoaded}
          isBroken={(app) => isInTrouble(stateNow(app))}
          onChoose={choose}
        />
      </Sheet>
      <AppTools
        grant={configured}
        app={appOf(configured)}
        save={setApp}
        onOpen={(grant, view) => void open(grant, view)}
        onClose={() => writeAddress('replaceState', hrefTo({ tab: 'setup' }))}
      />
    </Section>
  );
}
