'use client';

import { useEffect, useState } from 'react';
import { MenuItem, Stack } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import type { FlowNode } from '@/shared/types/flow';
import { appLabel, useAgentEditor, useStep } from '../editor';
import { Choice, SavedName } from './parts';

const text = (value: unknown) => typeof value === 'string' ? value : '';

interface Offered { uri: string; name: string }

/** Data that steps share: kept by a step of this agent, or offered by an app. */
export default function FileForm({ step }: { step: FlowNode }) {
  const { t } = useI18n();
  const { apps } = useAgentEditor();
  const { values, set } = useStep(step);
  const isFromApp = values.scope === 'mcp';
  const server = isFromApp ? text(values.boundServer) : '';
  const [offered, setOffered] = useState<{ server: string; files: Offered[] }>();
  useEffect(() => {
    if (!server) return;
    let isCurrent = true;
    void mcpService.listServerResources(server).catch(() => undefined).then(found => {
      if (!isCurrent) return;
      setOffered({ server, files: [
        ...(found?.resources ?? []).map(({ uri, name }) => ({ uri, name: name || uri })),
        ...(found?.resourceTemplates ?? []).map(({ uriTemplate, name }) => ({ uri: uriTemplate, name: name || uriTemplate })),
      ] });
    });
    return () => { isCurrent = false; };
  }, [server]);
  const files = offered?.server === server ? offered.files : [];
  const uri = text(values.uri);
  return (
    <Stack spacing={2.5}>
      <Choice
        label={t('agentPage.file.from')}
        value={isFromApp ? 'mcp' : 'run'}
        options={[{ value: 'run', label: t('agentPage.file.from.step') }, { value: 'mcp', label: t('agentPage.file.from.app') }]}
        onChange={scope => set({ scope })}
      />
      {!isFromApp && <SavedName label={t('agentPage.saved.name')} help={t('agentPage.file.name.help')} value={text(values.runName)} onChange={runName => set({ runName })} />}
      {isFromApp && (
        <Field select label={t('agentPage.fixed.app')} value={apps?.some(({ name }) => name === server) ? server : ''} error={server ? undefined : t('agentPage.fixed.app.needed')} onChange={event => set({ boundServer: event.target.value, uri: undefined })}>
          {apps?.map(app => <MenuItem key={app.name} value={app.name}>{appLabel(app)}</MenuItem>)}
        </Field>
      )}
      {files.length > 0 && (
        <Field select label={t('agentPage.file.which')} value={files.some(file => file.uri === uri) ? uri : ''} onChange={event => set({ uri: event.target.value })}>
          {files.map(file => <MenuItem key={file.uri} value={file.uri} sx={{ whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{file.name}</MenuItem>)}
        </Field>
      )}
      {server && <Field label={t('agentPage.file.address')} help={t('agentPage.file.address.help')} value={uri} onChange={event => set({ uri: event.target.value || undefined })} />}
    </Stack>
  );
}
