'use client';

import { Checkbox, FormControlLabel, Typography } from '@mui/material';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ChatSetup } from '@/shared/types/chatPage';
import { useSetupServices, type AppChoice } from './services';
import { Loaded, useLoaded } from './useLoaded';
import styles from './Setup.module.css';

type Apps = ChatSetup['apps'];

export function useAppsText(): (apps: Apps, names?: ReadonlyMap<string, string>) => string {
  const { t, tp, formatList } = useI18n();
  return (apps, names) => apps.length
    ? formatList(apps.map(({ server, tools }) => {
      const name = names?.get(server) ?? server;
      return tools ? `${name} (${tp('chat.setup.toolCount', tools.length)})` : name;
    }))
    : t('chat.setup.appsWhenNeeded');
}

export function AppsChooser({ apps, onChange, onTools }: {
  apps: Apps;
  onChange: (apps: Apps) => void;
  onTools: (app: AppChoice) => void;
}) {
  const { t, tp } = useI18n();
  const services = useSetupServices();
  const loaded = useLoaded(services.apps, 'apps');

  return (
    <div className={styles.chooser}>
      <Typography color="textSecondary">{t('chat.setup.appsHelp')}</Typography>
      <Loaded from={loaded} failed={t('chat.setup.appsNotLoaded')}>
        {connected => (
          <>
            {connected.map(app => {
              const chosen = apps.find(({ server }) => server === app.server);
              return (
                <div key={app.server} className={styles.checkRow}>
                  <FormControlLabel
                    control={<Checkbox checked={chosen !== undefined} />}
                    onChange={(_, isOn) => onChange(isOn
                      ? [...apps, { server: app.server }]
                      : apps.filter(({ server }) => server !== app.server))}
                    label={(
                      <>
                        {app.name}
                        {app.needsAttention && (
                          <Typography component="span" variant="body2" className={styles.wait}>{t('chat.setup.appNeedsYou')}</Typography>
                        )}
                      </>
                    )}
                  />
                  {chosen && (
                    <QuietButton
                      size="small"
                      endIcon={<ChevronRightRounded />}
                      aria-label={t('chat.setup.toolsOf', { app: app.name })}
                      onClick={() => onTools(app)}
                    >
                      {chosen.tools ? tp('chat.setup.toolCount', chosen.tools.length) : t('chat.setup.allTools')}
                    </QuietButton>
                  )}
                </div>
              );
            })}
            {!connected.length && <Typography color="textSecondary">{t('chat.setup.noApps')}</Typography>}
            <QuietButton href="/mcp">{t('chat.setup.connectApp')}</QuietButton>
          </>
        )}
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
  const loaded = useLoaded(services.toolsOf, server);
  const chosen = apps.find(app => app.server === server)?.tools;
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
                indeterminate={chosen !== undefined && chosen.length > 0}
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
                  checked={chosen === undefined || chosen.includes(name)}
                  onChange={(_, isOn) => {
                    const others = (chosen ?? tools.map(tool => tool.name)).filter(tool => tool !== name);
                    const next = isOn ? [...others, name] : others;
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
