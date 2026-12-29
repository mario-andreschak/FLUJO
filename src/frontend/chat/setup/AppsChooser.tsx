'use client';

import { useState } from 'react';
import { Checkbox, FormControlLabel, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { useAwayText } from '@/frontend/components/Fleet/useAwayText';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { machineOfFleetModelId } from '@/shared/fleetModels';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useSetupServices } from './services';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import styles from './Setup.module.css';

type Apps = ChatSetup['apps'];

/** What stands where no app was chosen, and what choosing one does. */
export function appsWords(isAgent: boolean, answererId: string | undefined) {
  if (isAgent) return { none: 'chat.setup.appsOfAgent', help: 'chat.setup.appsHelpOfAgent' } as const;
  if (machineOfFleetModelId(answererId) !== null) return { none: 'chat.setup.appsOfItsMachine', help: 'chat.setup.appsHelpOfItsMachine' } as const;
  return { none: 'chat.setup.appsWhenNeeded', help: 'chat.setup.appsHelp' } as const;
}

/** The apps of a chat in a line. Nothing when none was chosen. */
export function useAppsText(apps: Apps): string | undefined {
  const { t, tp, formatList } = useI18n();
  const services = useSetupServices();
  const connected = useReading(apps.length ? 'apps' : null, services.apps, ['servers', 'connections']).value;
  if (!apps.length) return undefined;
  return formatList(apps.map(({ server, tools }) => {
    const name = connected?.find(app => app.server === server)?.name ?? server;
    if (!tools) return name;
    return `${name} (${tools.length ? t('chat.setup.someTools') : tp('chat.setup.toolCount', 0)})`;
  }));
}

function ToolsButton({ server, name, tools, onOpen }: {
  server: string;
  name: string;
  tools: string[] | undefined;
  onOpen: () => void;
}) {
  const { t, tp } = useI18n();
  const services = useSetupServices();
  const offered = useReading(tools ? server : null, services.toolsOf).value;
  const count = offered ? offered.filter(tool => tools?.includes(tool.name)).length : tools?.length;
  return (
    <QuietButton
      size="small"
      endIcon={<ChevronRightRounded />}
      aria-label={t('chat.setup.toolsOf', { app: name })}
      onClick={onOpen}
    >
      {count === undefined ? t('chat.setup.allTools') : tp('chat.setup.toolCount', count)}
    </QuietButton>
  );
}

export function AppsChooser({ apps, help, onChange, onTools }: {
  apps: Apps;
  help: string;
  onChange: (apps: Apps) => void;
  onTools: (app: { server: string; name: string }) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const loaded = useReading('apps', services.apps, ['servers', 'connections']);
  const [before] = useState(apps);
  const awayText = useAwayText((loaded.value ?? []).map(({ machineId }) => machineId));

  return (
    <div className={styles.chooser}>
      <Typography color="textSecondary">{help}</Typography>
      <Loaded from={loaded} failed={t('chat.setup.appsNotLoaded')}>
        {connected => {
          const isConnected = (server: string) => connected.some(app => app.server === server);
          const gone = new Set([...before, ...apps].map(({ server }) => server).filter(server => !isConnected(server)));
          return (
            <>
              {[
                ...connected.map(app => ({ ...app, remark: awayText(app.machineId) ?? (app.needsAttention ? t('chat.setup.appNeedsYou') : undefined) })),
                ...[...gone].map(server => ({ server, name: server, remark: t('chat.setup.appGone') })),
              ].map(({ server, name, remark }) => {
                const chosen = apps.find(app => app.server === server);
                return (
                  <div key={server} className={styles.checkRow}>
                    <FormControlLabel
                      control={<Checkbox checked={chosen !== undefined} />}
                      onChange={(_, isOn) => onChange(isOn ? [...apps, { server }] : apps.filter(app => app !== chosen))}
                      label={(
                        <>
                          {name}
                          {remark && <Typography component="span" variant="body2" className={styles.wait}>{remark}</Typography>}
                        </>
                      )}
                    />
                    {chosen && !gone.has(server) && (
                      <ToolsButton server={server} name={name} tools={chosen.tools} onOpen={() => onTools({ server, name })} />
                    )}
                  </div>
                );
              })}
              {!connected.length && <Typography color="textSecondary">{t('chat.setup.noApps')}</Typography>}
              <QuietButton href="/mcp">{t('chat.setup.connectApp')}</QuietButton>
            </>
          );
        }}
      </Loaded>
    </div>
  );
}

export function ToolsChooser({ server, apps, onChange }: {
  server: string;
  apps: Apps;
  onChange: (apps: Apps) => void;
}) {
  const { t } = useI18n();
  const services = useSetupServices();
  const loaded = useReading(server, services.toolsOf, ['servers']);
  const chosen = apps.find(app => app.server === server)?.tools;
  const isChosen = (name: string) => chosen === undefined || chosen.includes(name);
  const change = (tools: string[] | undefined) =>
    onChange(apps.map(app => app.server === server ? { server, ...(tools ? { tools } : {}) } : app));

  return (
    <Loaded from={loaded} failed={t('chat.setup.toolsNotLoaded')}>
      {tools => tools.length ? (
        <div className={styles.chooser}>
          <FormControlLabel
            className={styles.toolRow}
            control={(
              <Checkbox
                checked={chosen === undefined}
                indeterminate={chosen !== undefined && tools.some(({ name }) => isChosen(name))}
                onChange={(_, isOn) => change(isOn ? undefined : [])}
              />
            )}
            label={t('chat.setup.allTools')}
          />
          {tools.map(({ name, description }) => (
            <FormControlLabel
              key={name}
              className={styles.toolRow}
              control={(
                <Checkbox
                  checked={isChosen(name)}
                  onChange={(_, isOn) => {
                    const next = tools.map(tool => tool.name).filter(tool => tool === name ? isOn : isChosen(tool));
                    change(next.length === tools.length ? undefined : next);
                  }}
                />
              )}
              label={(
                <>
                  <span className={styles.toolName}>{name}</span>
                  {description && <Typography component="span" variant="body2" color="textSecondary">{description}</Typography>}
                </>
              )}
            />
          ))}
        </div>
      ) : <Typography color="textSecondary">{t('chat.setup.noTools')}</Typography>}
    </Loaded>
  );
}
