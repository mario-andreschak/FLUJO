'use client';

import { useMemo, useState } from 'react';
import { Box, MenuItem, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { UltrateamView, UltrateamViewMessage } from '@/shared/types/ultrateam';
import { recipientOf, type MessageEvent } from './replay';
import { shortTime } from './teamText';
import { threadsOf } from './threads';

const KINDS: Array<NonNullable<UltrateamViewMessage['kind']>> = ['question', 'answer', 'progress', 'blocker', 'handoff'];
const ALL = '*';

function Message({ message }: { message: MessageEvent }) {
  const { t, formatNearTime } = useI18n();
  const who = (name: string) => (name === 'team' ? t('ultrateam.messages.team') : name === 'root' ? t('ultrateam.messages.chat') : name);
  const about = [message.kind && t(`ultrateam.messages.kind.${message.kind}`), message.taskId, shortTime(message.at, formatNearTime)].filter(Boolean).join(' · ');
  return (
    <>
      <Typography variant="body2" color="textSecondary">
        <Box component="span" sx={{ fontWeight: 570, color: 'text.primary' }}>{t('ultrateam.messages.to', { from: who(message.from), to: who(recipientOf(message)) })}</Box>{about && ` · ${about}`}
      </Typography>
      <Typography sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</Typography>
    </>
  );
}

/** Every message of the team, each answer below what it answers. */
export default function Messages({ team, messages }: { team: UltrateamView; messages: MessageEvent[] }) {
  const { t } = useI18n();
  const [member, setMember] = useState(ALL);
  const [kind, setKind] = useState(ALL);
  const shown = useMemo(() => messages.filter((message) => {
    const isForAll = recipientOf(message) === 'team' && message.from !== member && member !== 'root';
    return (member === ALL || message.from === member || message.to === member || isForAll) && (kind === ALL || message.kind === kind);
  }), [messages, member, kind]);
  const threads = useMemo(() => threadsOf(shown), [shown]);
  if (messages.length === 0) return <Typography variant="body2" color="textSecondary">{t('ultrateam.messages.none')}</Typography>;
  return (
    <Stack spacing={1.5}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 160px), 1fr))', gap: 1 }}>
        <Field select size="small" label={t('ultrateam.messages.filterMember')} value={member} onChange={(event) => setMember(event.target.value)}>
          <MenuItem value={ALL}>{t('ultrateam.messages.all')}</MenuItem>
          <MenuItem value="root">{t('ultrateam.messages.chat')}</MenuItem>
          {team.members.map(({ name }) => <MenuItem key={name} value={name}>{name}</MenuItem>)}
        </Field>
        <Field select size="small" label={t('ultrateam.messages.filterKind')} value={kind} onChange={(event) => setKind(event.target.value)}>
          <MenuItem value={ALL}>{t('ultrateam.messages.all')}</MenuItem>
          {KINDS.map((entry) => <MenuItem key={entry} value={entry}>{t(`ultrateam.messages.kind.${entry}`)}</MenuItem>)}
        </Field>
      </Box>
      {threads.length === 0 && <Typography variant="body2" color="textSecondary">{t('ultrateam.messages.noMatch')}</Typography>}
      <Stack component="ul" aria-label={t('ultrateam.tab.messages')} spacing={1.5} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {threads.map(({ message, replies }) => (
          <li key={message.messageId}>
            <Message message={message} />
            {replies.length > 0 && (
              <Stack component="ul" aria-label={t('ultrateam.messages.replies', { count: replies.length })} spacing={1} sx={{ listStyle: 'none', m: 0, mt: 1, p: 0, pl: 2, borderLeft: 1, borderColor: 'divider' }}>
                {replies.map((reply) => <li key={reply.messageId}><Message message={reply} /></li>)}
              </Stack>
            )}
          </li>
        ))}
      </Stack>
    </Stack>
  );
}
