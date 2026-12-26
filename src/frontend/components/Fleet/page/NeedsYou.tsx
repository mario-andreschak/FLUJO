'use client';

import { Box } from '@mui/material';
import { sayAsked } from '@/frontend/chat/list/rowFacts';
import { CutText, ItemRow, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { nameOfRow } from '@/frontend/utils/waitingWords';
import { askedBy } from '@/shared/chat/rowsElsewhere';
import { chatNameOf, type Matter } from '@/shared/types/chatPage';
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
          const about = askedBy(matter);
          const asked = sayAsked(about, words);
          const name = nameOfRow({ ...about, title: chatNameOf(matter) }, t);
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
