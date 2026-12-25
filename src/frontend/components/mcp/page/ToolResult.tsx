'use client';

import { useState } from 'react';
import { Alert, Box, Stack } from '@mui/material';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import McpAppFrame from '@/frontend/components/Chat/McpAppFrame';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import type { StreamingToolResult } from '@/frontend/services/mcp/streamingToolCall';
import { mcpRefusalText } from '@/frontend/utils/mcpRefusalText';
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
    return <Box sx={{ overflowWrap: 'anywhere', '& pre': { overflow: 'auto' } }}><ReactMarkdown remarkPlugins={[remarkGfm]}>{text}</ReactMarkdown></Box>;
  }
  const source = data && mimeType ? `data:${mimeType};base64,${data}` : undefined;
  if (type === 'image' && source) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- pictures from a tool are data URLs, which the Next image optimizer does not support
      <img src={source} alt={t('mcp.tester.imageAlt', { number: formatNumber(number) })} style={{ maxWidth: '100%', height: 'auto' }} />
    );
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
  const refusal = mcpRefusalText(answer, t);
  const raw = JSON.stringify(data ?? error ?? null, null, 2);
  const view = extractUiResourceUri(tool._meta);
  if (refusal) return <Alert severity="info">{refusal}</Alert>;
  if (!success) {
    return (
      <Alert severity="error">
        {t('apps.tool.failed')}
        {error && <PlainText>{error}</PlainText>}
      </Alert>
    );
  }
  return (
    <Stack spacing={1} role="status">
      {view && (
        <McpAppFrame
          defaultExpanded={settings?.mcp?.requireAppLaunchClick !== true}
          serverName={serverName}
          uri={view}
          toolName={tool.name}
          toolArgs={JSON.stringify(answer.arguments)}
          toolResultContent={JSON.stringify(data)}
        />
      )}
      {partsOf(data)?.map((part, index) => <ResultPart key={index} part={part} number={index + 1} />) ?? <PlainText>{raw}</PlainText>}
      {partsOf(data) && <Fold title={t('apps.tool.raw')} open={showsRaw} onToggle={setShowsRaw}><PlainText>{raw}</PlainText></Fold>}
    </Stack>
  );
}
