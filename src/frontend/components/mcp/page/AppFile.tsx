'use client';

import { useCallback } from 'react';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { mcpRefusalText } from '@/frontend/utils/mcpRefusalText';
import PlainText from './PlainText';

interface Content { text?: string; blob?: string; mimeType?: string }

/** What is in one file of an app. */
export default function AppFile({ serverName, uri }: { serverName: string; uri: string }) {
  const { t, formatNumber } = useI18n();
  const text = useReading(`${serverName} ${uri}`, async () => {
    const answer = await mcpService.readResource(serverName, uri);
    if (!answer.success) return mcpRefusalText(answer, t) || answer.error || t('mcp.capabilities.readFailed');
    const contents = (answer.data as { contents?: Content[] } | undefined)?.contents ?? [];
    return contents.map(({ text, blob, mimeType }) => text ?? t('mcp.capabilities.binary', {
      type: mimeType ?? t('mcp.capabilities.data'),
      count: formatNumber(blob?.length ?? 0),
    })).join('\n\n') || t('mcp.capabilities.empty');
  });
  return <Loaded from={text} failed={t('mcp.capabilities.readFailed')}>{value => <PlainText>{value}</PlainText>}</Loaded>;
}
