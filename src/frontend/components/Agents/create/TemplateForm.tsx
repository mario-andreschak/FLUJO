'use client';

import { useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Field, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { rolesService } from '@/frontend/services/roles';
import type { PublicRole } from '@/shared/types/enduringAgent';
import type { MCPServerConfig } from '@/shared/types/mcp';
import { appLabel } from '../steps/editor';

const LONGEST = { name: 160, prompt: 20_000 };

/** A new template, or another version of one. Agents made from it before keep the version they have. */
export default function TemplateForm({ template, apps, onSaved, onCancel }: {
  template?: PublicRole;
  apps: readonly MCPServerConfig[];
  onSaved: (template: PublicRole) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(template?.name ?? '');
  const [prompt, setPrompt] = useState(template?.prompt ?? '');
  const [chosen, setChosen] = useState(() => template?.suggestedApps.map(({ mcpServerName }) => mcpServerName) ?? []);
  const doing = useDoing();
  const choices = [...apps.map(app => ({ key: app.name, label: appLabel(app) })), ...chosen.filter(key => !apps.some(app => app.name === key)).map(key => ({ key, label: key }))];

  const save = async () => {
    const values = { name: name.trim(), prompt: prompt.trim(), suggestedApps: chosen.map(mcpServerName => ({ mcpServerName })) };
    if (!template) return rolesService.create(values);
    const { currentVersionId } = await rolesService.get(template.id);
    return rolesService.update(template.id, { ...values, expectedCurrentVersionId: currentVersionId });
  };

  return (
    <Stack component="form" spacing={2.5} onSubmit={event => { event.preventDefault(); void doing.run(save, onSaved); }}>
      <Field autoFocus label={t('agents.templates.name')} value={name} slotProps={{ htmlInput: { maxLength: LONGEST.name } }} onChange={event => setName(event.target.value)} />
      <Field multiline minRows={6} label={t('agents.templates.prompt')} help={t('agents.templates.prompt.help')} value={prompt} slotProps={{ htmlInput: { maxLength: LONGEST.prompt } }} onChange={event => setPrompt(event.target.value)} />
      {choices.length > 0 && (
        <Field
          select
          label={t('agents.templates.apps')}
          help={t('agents.templates.apps.help')}
          value={chosen}
          onChange={event => setChosen([event.target.value].flat())}
          slotProps={{ select: { multiple: true } }}
        >
          {choices.map(({ key, label }) => <MenuItem key={key} value={key}>{label}</MenuItem>)}
        </Field>
      )}
      <Failed reason={doing.failed}>{t('agents.templates.notChanged')}</Failed>
      <Stack direction="row" spacing={1}>
        <MainButton type="submit" loading={doing.isBusy} disabled={!name.trim() || !prompt.trim()}>{t('agents.templates.save')}</MainButton>
        <QuietButton onClick={onCancel}>{t('common.cancel')}</QuietButton>
      </Stack>
    </Stack>
  );
}
