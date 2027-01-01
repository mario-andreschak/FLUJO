'use client';

import { useState } from 'react';
import { Autocomplete, Box, Stack, Typography } from '@mui/material';
import SchemaParamsForm from '@/frontend/components/shared/SchemaParamsForm';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { mcpService } from '@/frontend/services/mcp';
import type { McpPollTriggerConfig } from '@/shared/types/plannedExecution';
import { intervalMsToCron } from '@/utils/shared/cron';
import AppField from './AppField';
import HowOften from './HowOften';

interface Tool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface AppChangeStartProps {
  config: McpPollTriggerConfig;
  onChange: (config: McpPollTriggerConfig) => void;
}

/** Shows what the tool answers right now, so a person sees what FLUJO will compare. */
function TryNow({ config }: { config: McpPollTriggerConfig }) {
  const { t } = useI18n();
  const [isAsking, setIsAsking] = useState(false);
  const [answer, setAnswer] = useState<{ text: string; isFailed: boolean }>();
  const ask = async () => {
    setIsAsking(true);
    setAnswer(undefined);
    try {
      const { error, data } = await mcpService.callTool(config.serverName, config.toolName, config.args ?? {}) ?? {};
      setAnswer(error ? { text: String(error), isFailed: true } : { text: JSON.stringify(data, null, 2) ?? '', isFailed: false });
    } catch (error) {
      setAnswer({ text: String(error), isFailed: true });
    } finally {
      setIsAsking(false);
    }
  };
  return (
    <div>
      <QuietButton onClick={() => void ask()} loading={isAsking}>{t('automations.start.tryNow')}</QuietButton>
      <Box aria-live="polite">
        {answer?.isFailed && <Typography variant="body2" color="error">{t('automations.start.tryFailed')}</Typography>}
        {answer && <Box component="pre" tabIndex={0} sx={{ m: 0, mt: 1, maxHeight: 240, overflow: 'auto', color: 'text.secondary', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{answer.text}</Box>}
      </Box>
    </div>
  );
}

async function toolsOf(app: string): Promise<Tool[]> {
  mcpService.clearToolsCache(app);
  const { tools, error } = await mcpService.listServerTools(app) as { tools: Tool[]; error?: string };
  if (error) throw new Error(error);
  return tools;
}

/** Asks a tool of an app again and again and starts when it answers something new. */
export default function AppChangeStart({ config, onChange }: AppChangeStartProps) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { serverName, toolName } = config;
  const offer = useReading(serverName ? `tools of ${serverName}` : null, () => toolsOf(serverName), ['servers']);
  const tools = offer.value;
  const tool = tools?.find(({ name }) => name === toolName);
  useHasControl(tool && 'trigger.args');

  return (
    <Stack spacing={1.5}>
      <AppField app={serverName} offer={offer} onPick={app => onChange({ ...config, serverName: app, toolName: '', args: {} })} />
      <Autocomplete
        disabled={!serverName || isLookOnly}
        loading={!tools && !offer.failure}
        loadingText={t('common.loading')}
        noOptionsText={t(offer.failure ? 'automations.plan.notRead' : 'ui.list.nothingFound')}
        options={tools?.map(({ name }) => name) ?? []}
        value={toolName || null}
        onChange={(_event, picked) => onChange({ ...config, toolName: picked ?? '', args: {} })}
        renderInput={params => <Field {...params} label={t('automations.start.tool')} help={tool?.description} />}
      />
      {tool && (
        <SchemaParamsForm schema={tool.inputSchema} values={config.args ?? {}} onChange={args => onChange({ ...config, args })} />
      )}
      {serverName && toolName && <TryNow key={`${serverName}:${toolName}`} config={config} />}
      <HowOften timetable={{ cron: config.cron ?? intervalMsToCron(config.intervalMs), timezone: config.timezone }} onChange={({ cron, timezone }) => onChange({ ...config, cron, timezone })} />
      <Typography variant="body2" color="textSecondary">{t('automations.start.appChangeHelp')}</Typography>
    </Stack>
  );
}
