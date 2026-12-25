'use client';

import { Box } from '@mui/material';
import { chatAddress } from '@/frontend/chat/addresses';
import { sayAsked } from '@/frontend/chat/list/rowFacts';
import { CutText, ItemRow, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatNameOf, type Matter } from '@/shared/types/chatPage';
import { lineOf } from '@/shared/utils/lineOf';
import { clock } from './machineWords';

/** What waits for the person on a machine. Each one is answered in its chat, from here, where all of it stands. */
export default function NeedsYou({ matters }: { matters: readonly Matter[] }) {
  const words = useI18n();
  const { t } = words;
  if (!matters.length) return null;
  const knownAt = matters[0].machine?.knownAt;
  return (
    <Section
      title={t('chat.list.state.needsYou')}
      description={knownAt !== undefined && t('machines.state.asOf', { time: clock(new Date(knownAt).toISOString(), words) })}
    >
      <Box component="ul" sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
        {matters.map((matter) => {
          const asked = sayAsked(matter.kind === 'approval' ? 'wants' : 'asks', lineOf(matter.text), t);
          const name = chatNameOf(matter);
          return (
            <li key={matter.id}>
              <ItemRow primary={name || asked} secondary={name && <CutText component="span" variant="inherit" lines={2}>{asked}</CutText>} href={chatAddress(matter.chat)} />
            </li>
          );
        })}
      </Box>
    </Section>
  );
}
