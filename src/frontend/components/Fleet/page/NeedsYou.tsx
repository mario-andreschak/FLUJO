'use client';

import { Box } from '@mui/material';
import { chatAddress } from '@/frontend/chat/addresses';
import { ItemRow, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter } from '@/shared/types/chatPage';

/** What waits for the person on a machine. Each one is answered in its chat, from here. */
export default function NeedsYou({ matters }: { matters: readonly Matter[] }) {
  const { t } = useI18n();
  if (!matters.length) return null;
  return (
    <Section title={t('chat.list.state.needsYou')}>
      <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
        {matters.map(({ id, chat, title, text }) => (
          <li key={id}><ItemRow primary={title || text} secondary={title && text} href={chatAddress(chat)} /></li>
        ))}
      </Box>
    </Section>
  );
}
