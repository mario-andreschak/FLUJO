"use client";

import { Box, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyNames } from '@/frontend/hooks/useKeyNames';
import type { TranslationKey } from '@/frontend/i18n';

const GROUPS = [
  { title: 'keys.everywhere', rows: [
    ['Ctrl+Shift+O', 'chat.list.new'], ['Ctrl+K', 'chat.list.search'], ['Ctrl+/', '?', 'keys.show'], ['Ctrl+Z', 'keys.undo'],
  ] },
  { title: 'keys.box', rows: [
    ['Enter', 'keys.send'], ['Shift+Enter', 'keys.newLine'], ['↑', 'keys.lastMessage'], ['@', 'keys.name'], ['/', 'keys.commands'], ['Esc', 'keys.stop'],
  ] },
  { title: 'keys.talk', rows: [['Ctrl+F', 'keys.find'], ['↑', '↓', 'keys.messages']] },
  { title: 'keys.list', rows: [['↑', '↓', 'keys.chats'], ['Space', 'keys.choose'], ['F2', 'keys.rename'], ['Delete', 'keys.delete.means']] },
] as const satisfies readonly { title: TranslationKey; rows: readonly (readonly [...string[], TranslationKey])[] }[];

/** Every key FLUJO has for the chats. */
export default function KeyList() {
  const { t } = useI18n();
  const { nameOf } = useKeyNames();
  return GROUPS.map(({ title, rows }) => (
    <Box key={title} component="section" sx={{ mb: 2 }}>
      <Typography component="h3" sx={{ fontWeight: 570, mb: 0.5 }}>{t(title)}</Typography>
      <Box component="dl" sx={{ m: 0 }}>
        {rows.map(row => {
          const text = row.at(-1) as TranslationKey;
          return (
            <Box key={text} sx={{ display: 'flex', gap: 2, py: 0.5 }}>
              <Box component="dt" sx={{ display: 'flex', flex: '0 0 150px', flexWrap: 'wrap', gap: 0.5 }}>
                {row.slice(0, -1).map(keys => (
                  <Box key={keys} component="kbd" sx={{ alignSelf: 'flex-start', px: 0.75, border: 1, borderColor: 'divider', borderRadius: 0.75, fontFamily: 'inherit', fontSize: 'var(--font-small)', lineHeight: '20px' }}>
                    {nameOf(keys)}
                  </Box>
                ))}
              </Box>
              <Typography component="dd" variant="body2" sx={{ m: 0, minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>{t(text)}</Typography>
            </Box>
          );
        })}
      </Box>
    </Box>
  ));
}
