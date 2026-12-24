'use client';

import { Typography } from '@mui/material';
import ToolParameterPresetsEditor from '@/frontend/components/mcp/ToolParameterPresetsEditor';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AppConfig, AppState } from './appFacts';
import type { AppChanges } from './appsStore';
import { useAbilities } from './useAbilities';

/** Values an app always gets for its tools, so no AI has to fill them in. */
export default function AppPresets({ app, state, onChange }: { app: AppConfig; state?: AppState; onChange: (changes: AppChanges) => void }) {
  const { t } = useI18n();
  const canAsk = state?.kind === 'works' || state?.kind === 'sleeps';
  const { value } = useAbilities(canAsk ? app.name : null, '');
  if (!canAsk) return <Typography color="textSecondary">{t('apps.presets.notNow')}</Typography>;
  if (!value) return <Typography role="status" color="textSecondary">{t('common.loading')}</Typography>;
  return (
    <ToolParameterPresetsEditor
      tools={value.tools}
      value={app.toolParameterPresets}
      onChange={toolParameterPresets => onChange({ toolParameterPresets })}
      title={t('apps.presets')}
      description={t('apps.presets.about')}
      workspaceRoots={app.roots?.length ? app.roots : [app.rootPath]}
    />
  );
}
