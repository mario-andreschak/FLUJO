'use client';

import { useState } from 'react';
import { LinearProgress, Stack, Typography } from '@mui/material';
import SchemaParamsForm from '@/frontend/components/shared/SchemaParamsForm';
import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useCancelableWork } from '@/frontend/hooks/useCancelableWork';
import { mcpService } from '@/frontend/services/mcp';
import type { StreamingToolProgress } from '@/frontend/services/mcp/streamingToolCall';
import type { MCPToolResponse } from '@/shared/types/mcp';
import ToolResult, { type ToolAnswer } from './ToolResult';
import { typedArguments } from './toolArguments';

/** Tries one tool: its fields, a button, what came back. It never runs by itself. */
export default function ToolTry({ serverName, tool, prefilled }: {
  serverName: string;
  tool: MCPToolResponse;
  /** What a link or a chat already filled in. */
  prefilled?: Record<string, unknown>;
}) {
  const { t } = useI18n();
  const work = useCancelableWork();
  const [values, setValues] = useState(() => typedArguments(tool.inputSchema, prefilled ?? {}));
  const [isValid, setIsValid] = useState(true);
  const [progress, setProgress] = useState<StreamingToolProgress>();
  const [isBusy, setIsBusy] = useState(false);
  const [answer, setAnswer] = useState<ToolAnswer>();

  const run = async () => {
    const signal = work.begin();
    setIsBusy(true);
    setProgress(undefined);
    setAnswer(undefined);
    const sent = typedArguments(tool.inputSchema, values);
    const result = await mcpService.callTool(serverName, tool.name, sent, undefined, signal, setProgress);
    setIsBusy(false);
    if (result.errorType !== 'cancelled') setAnswer({ arguments: sent, ...result });
  };

  return (
    <Stack spacing={2}>
      <SchemaParamsForm schema={tool.inputSchema} values={values} onChange={setValues} onValidityChange={setIsValid} />
      <Stack direction="row" spacing={1}>
        <MainButton loading={isBusy} disabled={!isValid} onClick={() => void run()}>{t('apps.tool.try')}</MainButton>
        {isBusy && <QuietButton onClick={work.cancel}>{t('apps.tool.stop')}</QuietButton>}
      </Stack>
      {isBusy && (
        <div role="status">
          <LinearProgress {...(progress?.total ? { variant: 'determinate', value: Math.min(100, progress.progress / progress.total * 100) } : {})} />
          {progress?.message && <Typography variant="body2" color="textSecondary">{progress.message}</Typography>}
        </div>
      )}
      {answer && <ToolResult serverName={serverName} tool={tool} answer={answer} />}
    </Stack>
  );
}
