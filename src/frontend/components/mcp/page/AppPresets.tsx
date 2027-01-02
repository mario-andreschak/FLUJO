'use client';

import { useState } from 'react';
import { Typography } from '@mui/material';
import ToolPresetFields, { propertiesOf } from '@/frontend/components/mcp/ToolPresetFields';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { useI18n } from '@/frontend/contexts/I18nContext';
import AbilityList from './AbilityList';
import type { AppConfig, AppState } from './appFacts';
import type { AppChanges } from './appsStore';
import { useAbilities } from './useAbilities';

/** Values an app always gets for its tools, so no AI has to fill them in. */
export default function AppPresets({ app, state, onChange }: { app: AppConfig; state?: AppState; onChange: (changes: AppChanges) => void }) {
  const { t, tp } = useI18n();
  const [open, setOpen] = useState<string>();
  const canAsk = state?.kind === 'works' || state?.kind === 'sleeps';
  const { value } = useAbilities(canAsk ? app : null, '');
  const offered = value?.tools.map(({ name }) => name);
  useHasControl(offered && Object.keys(app.toolParameterPresets ?? {}).every(name => offered.includes(name)) && 'toolParameterPresets');
  if (!canAsk) return <Typography color="textSecondary">{t('apps.presets.notNow')}</Typography>;
  if (!value) return <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>;
  const tools = value.tools.filter(tool => Object.keys(propertiesOf(tool)).length);
  return (
    <>
      <Typography variant="body2" color="textSecondary">{t(tools.length ? 'apps.presets.about' : 'apps.presets.none')}</Typography>
      <AbilityList
        title={t('apps.tools')}
        action={t('apps.presets.set')}
        openId={open}
        onOpen={setOpen}
        items={tools.map(tool => {
          const count = Object.keys(app.toolParameterPresets?.[tool.name] ?? {}).length;
          return {
            id: tool.name,
            name: tool.title ?? tool.name,
            about: count ? tp('apps.presets.count', count, { count }) : undefined,
            body: () => (
              <ToolPresetFields
                tool={tool}
                value={app.toolParameterPresets}
                onChange={toolParameterPresets => onChange({ toolParameterPresets })}
                workspaceRoots={app.roots?.length ? app.roots : [app.rootPath]}
                placeholder={t('apps.presets.value')}
              />
            ),
          };
        })}
      />
    </>
  );
}
