'use client';

import { useState } from 'react';
import { Alert, Stack } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { mcpService } from '@/frontend/services/mcp';
import { mcpRefusalText } from '@/frontend/utils/mcpRefusalText';
import type { MCPGetPromptResult, MCPPrompt } from '@/shared/types/mcp';
import PlainText from './PlainText';

/** The words of a prompt, with the blanks the person filled in. */
export default function AppPrompt({ serverName, prompt }: { serverName: string; prompt: MCPPrompt }) {
  const { t } = useI18n();
  const reading = useDoing();
  const [values, setValues] = useState<Record<string, string>>({});
  const [text, setText] = useState<string>();
  const blanks = prompt.arguments ?? [];

  const show = async () => {
    const answer = await mcpService.getPrompt(serverName, prompt.name, values);
    if (!answer.success) throw new Error(mcpRefusalText(answer, t) || answer.error || t('mcp.capabilities.promptFailed'));
    const messages = (answer.data as MCPGetPromptResult | undefined)?.messages ?? [];
    return messages.map(({ content }) => 'text' in content && typeof content.text === 'string' ? content.text : JSON.stringify(content, null, 2))
      .join('\n\n') || t('mcp.capabilities.noMessages');
  };

  return (
    <Stack
      component="form"
      spacing={2}
      sx={{ alignItems: 'stretch' }}
      onSubmit={event => { event.preventDefault(); void reading.run(show, setText); }}
    >
      {blanks.map(({ name, description, required }) => (
        <Field
          key={name}
          label={name}
          help={description}
          required={required}
          value={values[name] ?? ''}
          onChange={event => setValues(current => ({ ...current, [name]: event.target.value }))}
        />
      ))}
      <QuietButton type="submit" loading={reading.isBusy} sx={{ alignSelf: 'flex-start' }}>{t('apps.prompt.show')}</QuietButton>
      {reading.failed !== undefined && <Alert severity="error">{reading.failed}</Alert>}
      {text !== undefined && <PlainText>{text}</PlainText>}
    </Stack>
  );
}
