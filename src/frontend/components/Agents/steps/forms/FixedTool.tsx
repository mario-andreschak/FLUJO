'use client';

import { useState } from 'react';
import { Box, FormHelperText, MenuItem, Stack, Typography } from '@mui/material';
import SchemaParamsForm from '@/frontend/components/shared/SchemaParamsForm';
import { CheckedField, Field, Fold, QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerTools } from '@/frontend/hooks/useServerTools';
import { mcpService } from '@/frontend/services/mcp';
import { appLabel, useAgentEditor } from '../editor';
import { areUsableArguments, readArguments, type Patch, type ToolEntry } from './fixedEntries';
import { Choice, SavedName, Toggle } from './parts';
import { reasonOf, RequestError } from '@/frontend/utils/request';

export default function FixedTool({ entry, onChange }: { entry: ToolEntry; onChange: (patch: Patch<ToolEntry>) => void }) {
  const { t } = useI18n();
  const { apps } = useAgentEditor();
  const [showsRaw, setShowsRaw] = useState(false);
  const server = entry.serverName ?? '';
  const isReal = entry.executionMode === 'real';
  const { tools, isLoading, error } = useServerTools(server || null);
  const tool = tools.find(({ name }) => name === entry.toolName);
  const values = readArguments(entry.argumentsJson);
  return (
    <Stack spacing={2}>
      <Field
        select
        label={t('agentEdit.fixed.app')}
        value={apps ? server : ''}
        error={server ? undefined : t('agentEdit.fixed.app.needed')}
        onChange={event => onChange({ serverName: event.target.value, toolName: '', argumentsJson: '{}', result: '' })}
      >
        {server && !apps?.some(({ name }) => name === server) && <MenuItem value={server}>{server}</MenuItem>}
        {apps?.map(app => <MenuItem key={app.name} value={app.name}>{appLabel(app)}</MenuItem>)}
      </Field>
      {server && (
        <Field
          select
          label={t('agentEdit.fixed.tool')}
          value={entry.toolName}
          help={isLoading ? t('common.loading') : tool?.description}
          error={error ? t('agentEdit.app.noTools') : !isLoading && !entry.toolName ? t('agentEdit.fixed.tool.needed') : undefined}
          onChange={event => onChange({ toolName: event.target.value, argumentsJson: '{}', result: '' })}
        >
          {entry.toolName && !tool && <MenuItem value={entry.toolName}>{entry.toolName}</MenuItem>}
          {tools.map(({ name }) => <MenuItem key={name} value={name}>{name}</MenuItem>)}
        </Field>
      )}
      {tool && values && (
        <Box role="group" aria-label={t('agentEdit.fixed.values')}>
          <Typography component="h5" variant="subtitle2" sx={{ mb: 1 }}>{t('agentEdit.fixed.values')}</Typography>
          <SchemaParamsForm schema={tool.inputSchema as Record<string, unknown>} values={values} onChange={next => onChange({ argumentsJson: JSON.stringify(next, null, 2) })} />
        </Box>
      )}
      {entry.toolName && (
        <Fold title={t('agentEdit.fixed.raw')} open={showsRaw || !values} onToggle={setShowsRaw}>
          <CheckedField<string>
            label={t('agentEdit.fixed.raw')}
            help={t('agentEdit.fixed.raw.help')}
            wrong={t('agentEdit.fixed.raw.wrong')}
            multiline
            minRows={3}
            mono
            shown={entry.argumentsJson}
            read={text => areUsableArguments(text) ? text : null}
            onChange={argumentsJson => onChange({ argumentsJson })}
          />
        </Fold>
      )}
      <Choice
        label={t('agentEdit.fixed.when')}
        value={isReal ? 'real' : 'mock'}
        options={[{ value: 'real', label: t('agentEdit.fixed.when.real') }, { value: 'mock', label: t('agentEdit.fixed.when.mock') }]}
        onChange={executionMode => onChange({ executionMode, ...(executionMode === 'mock' ? { onError: undefined } : {}) })}
      />
      {isReal ? <RealCall entry={entry} onChange={onChange} /> : <FixedResult entry={entry} onChange={onChange} />}
      <SavedName label={t('agentEdit.fixed.saveResult')} help={t('agentEdit.saved.variable.help')} value={entry.captureVariable} onChange={captureVariable => onChange({ captureVariable })} />
      {entry.captureVariable && (
        <Choice
          label={t('flows.human.reviewFormat')}
          value={entry.resultFormat ?? 'text'}
          options={[{ value: 'text', label: t('flows.human.formatText') }, { value: 'json', label: 'JSON' }]}
          onChange={resultFormat => onChange({ resultFormat })}
        />
      )}
    </Stack>
  );
}

function RealCall({ entry, onChange }: { entry: ToolEntry; onChange: (patch: Patch<ToolEntry>) => void }) {
  const { t } = useI18n();
  return (
    <>
      <Choice
        label={t('agentEdit.fixed.onError')}
        value={entry.onError ?? 'continue'}
        options={[{ value: 'continue', label: t('agentEdit.fixed.onError.goOn') }, { value: 'fail', label: t('agentEdit.fixed.onError.stop') }]}
        onChange={onError => onChange({ onError })}
      />
      <Toggle label={t('flows.static.requireApproval')} checked={entry.requireApproval === true} onChange={isOn => onChange({ requireApproval: isOn || undefined })} />
      {entry.requireApproval && (
        <Choice
          label={t('flows.human.onReject')}
          value={entry.onReject ?? 'stop'}
          options={[{ value: 'stop', label: t('flows.human.choiceStop') }, { value: 'continue', label: t('agentEdit.person.goOn') }]}
          onChange={onReject => onChange({ onReject })}
        />
      )}
    </>
  );
}

/** A result that is always the same: written by hand, or taken from calling the tool once. */
function FixedResult({ entry, onChange }: { entry: ToolEntry; onChange: (patch: Patch<ToolEntry>) => void }) {
  const { t } = useI18n();
  const [state, setState] = useState<'calling' | { problem: string }>();
  const call = async () => {
    setState('calling');
    try {
      const answer = await mcpService.callTool(entry.serverName!, entry.toolName, readArguments(entry.argumentsJson) ?? {});
      if (answer.error || answer.success === false) setState({ problem: new RequestError(answer, answer.statusCode ?? 500).message });
      else {
        const isSameCall = ({ serverName, toolName, argumentsJson }: ToolEntry) =>
          serverName === entry.serverName && toolName === entry.toolName && argumentsJson === entry.argumentsJson;
        onChange(current => isSameCall(current) ? { result: JSON.stringify(answer.data ?? answer, null, 2) } : {});
        setState(undefined);
      }
    } catch (cause) {
      setState({ problem: reasonOf(cause) });
    }
  };
  return (
    <Box>
      <Field label={t('agentEdit.fixed.fixedResult')} multiline minRows={3} value={entry.result} onChange={event => onChange({ result: event.target.value })} />
      {entry.serverName && entry.toolName && (
        <QuietButton changes sx={{ mt: 1 }} loading={state === 'calling'} onClick={() => void call()}>{t('agentEdit.fixed.callOnce')}</QuietButton>
      )}
      {typeof state === 'object' && <FormHelperText component="div" error><Reason says={t('agentEdit.fixed.callFailed')}>{state.problem}</Reason></FormHelperText>}
    </Box>
  );
}
