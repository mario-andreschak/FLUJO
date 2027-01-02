'use client';

import { useMemo, useState } from 'react';
import { Alert, Box, Stack } from '@mui/material';
import { PageView } from '@/frontend/appViews/PageView';
import { Fold, Picture, Reason } from '@/frontend/components/ui';
import Markdown from '@/frontend/components/ui/Markdown';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import type { StreamingToolResult } from '@/frontend/services/mcp/streamingToolCall';
import { RequestError } from '@/frontend/utils/request';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { extractUiResourceUri } from '@/shared/utils/mcpApps';
import PlainText from './PlainText';

export interface ToolAnswer extends StreamingToolResult {
  arguments: Record<string, unknown>;
}

interface Part { type?: string; text?: string; data?: string; mimeType?: string }

const partsOf = (data: unknown): Part[] | undefined => {
  const content = data !== null && typeof data === 'object' ? (data as { content?: unknown }).content : undefined;
  return Array.isArray(content) ? content as Part[] : undefined;
};

function ResultPart({ part, number }: { part: Part; number: number }) {
  const { t, formatNumber } = useI18n();
  const { type, text, data, mimeType } = part;
  if (type === 'text' && text !== undefined) {
    return <Box sx={{ overflowWrap: 'anywhere', '& pre': { overflow: 'auto' } }}><Markdown text={text} /></Box>;
  }
  const source = data && mimeType ? `data:${mimeType};base64,${data}` : undefined;
  if (type === 'image' && source) {
    return <Picture src={source} name={t('mcp.tester.imageAlt', { number: formatNumber(number) })} />;
  }
  if (type === 'audio' && source) return <audio controls src={source} style={{ width: '100%' }}>{t('mcp.tester.audioUnsupported')}</audio>;
  return <PlainText>{JSON.stringify(part, null, 2)}</PlainText>;
}

/** What a tool answered: its view first, then its words and pictures. */
export default function ToolResult({ serverName, tool, answer }: { serverName: string; tool: MCPToolResponse; answer: ToolAnswer }) {
  const { t } = useI18n();
  const { settings } = useStorage();
  const [showsRaw, setShowsRaw] = useState(false);
  const { success, data, error } = answer;
  const raw = JSON.stringify(data ?? error ?? null, null, 2);
  const view = extractUiResourceUri(tool._meta);
  const call = useMemo(
    () => ({ toolName: tool.name, args: JSON.stringify(answer.arguments), content: JSON.stringify(answer.data) }),
    [tool, answer],
  );
  if (!success) {
    return (
      <Alert severity="error">
        <Reason says={t('apps.tool.failed')}>{new RequestError(answer, answer.statusCode ?? 500).message}</Reason>
      </Alert>
    );
  }
  return (
    <Stack spacing={1} role="status">
      {view && (
        <PageView
          serverName={serverName}
          name={tool.title ?? tool.annotations?.title}
          uri={view}
          call={call}
          opens={settings?.mcp?.requireAppLaunchClick !== true}
        />
      )}
      {partsOf(data)?.map((part, index) => <ResultPart key={index} part={part} number={index + 1} />) ?? <PlainText>{raw}</PlainText>}
      {partsOf(data) && <Fold title={t('apps.tool.raw')} open={showsRaw} onToggle={setShowsRaw}><PlainText>{raw}</PlainText></Fold>}
    </Stack>
  );
}
