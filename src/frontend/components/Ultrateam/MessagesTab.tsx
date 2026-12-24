'use client';

import React, { useMemo, useState } from 'react';
import { Box, Chip, FormControl, InputLabel, MenuItem, Paper, Select, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { UltrateamView, UltrateamViewMessage } from '@/shared/types/ultrateam';
import { recipientOf, type MessageEvent } from './replay';

/** The Messages tab (#1870): every message of the team, filtered by member and kind, answers under what they answer. */

const KINDS: Array<NonNullable<UltrateamViewMessage['kind']>> = ['question', 'answer', 'progress', 'blocker', 'handoff'];
const ALL = '*';

interface Thread { message: MessageEvent; replies: MessageEvent[] }

/** Answers go under the message they answer (an answer to an answer joins the same thread). */
export function threadsOf(messages: MessageEvent[]): Thread[] {
  const byId = new Map<string, MessageEvent>();
  for (const message of messages) {
    byId.set(message.messageId, message);
    if (message.groupId) byId.set(message.groupId, message);
  }
  const rootOf = (message: MessageEvent): MessageEvent => {
    let current = message;
    const seen = new Set<string>();
    while (current.replyTo && byId.has(current.replyTo) && !seen.has(current.replyTo)) {
      seen.add(current.replyTo);
      current = byId.get(current.replyTo)!;
    }
    return current;
  };
  const threads = new Map<MessageEvent, Thread>();
  const order: Thread[] = [];
  for (const message of messages) {
    const root = rootOf(message);
    let thread = threads.get(root);
    if (!thread) {
      thread = { message: root, replies: [] };
      threads.set(root, thread);
      order.push(thread);
    }
    if (root !== message) thread.replies.push(message);
  }
  return order;
}

function time(at: string): string {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export const MessagesTab: React.FC<{ team: UltrateamView; messages: MessageEvent[] }> = ({ team, messages }) => {
  const { t } = useI18n();
  const [member, setMember] = useState(ALL);
  const [kind, setKind] = useState(ALL);
  const who = (name: string) => name === 'team' ? t('ultrateam.messages.team') : name === 'root' ? t('ultrateam.messages.chat') : name;
  const shown = useMemo(() => messages.filter((message) => (member === ALL || message.from === member || message.to === member || (recipientOf(message) === 'team' && message.from !== member && member !== 'root'))
    && (kind === ALL || message.kind === kind)), [messages, member, kind]);
  const threads = useMemo(() => threadsOf(shown), [shown]);
  const line = (message: MessageEvent, reply: boolean) => (
    <Box key={message.messageId} role="listitem" sx={{ pl: reply ? 2 : 0, borderLeft: reply ? 2 : 0, borderColor: 'divider', mt: reply ? 0.75 : 0 }}>
      <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <Typography variant="caption" sx={{ fontWeight: 700 }}>{t('ultrateam.messages.to', { from: who(message.from), to: who(recipientOf(message)) })}</Typography>
        {message.kind && <Chip size="small" variant="outlined" label={t(`ultrateam.messages.kind.${message.kind}` as TranslationKey)} sx={{ height: 18 }} />}
        {message.taskId && <Chip size="small" variant="outlined" label={message.taskId} sx={{ height: 18 }} />}
        <Typography variant="caption" color="text.secondary">{time(message.at)}</Typography>
      </Stack>
      <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap' }}>{message.text}</Typography>
    </Box>
  );
  return (
    <Box>
      <Stack direction="row" useFlexGap spacing={1} sx={{ mb: 1, flexWrap: 'wrap' }}>
        <FormControl size="small" sx={{ minWidth: 160 }}>
          <InputLabel id="ultrateam-messages-member">{t('ultrateam.messages.filterMember')}</InputLabel>
          <Select labelId="ultrateam-messages-member" label={t('ultrateam.messages.filterMember')} value={member} onChange={(event) => setMember(String(event.target.value))}>
            <MenuItem value={ALL}>{t('ultrateam.messages.all')}</MenuItem>
            <MenuItem value="root">{t('ultrateam.messages.chat')}</MenuItem>
            {team.members.map((candidate) => <MenuItem key={candidate.name} value={candidate.name}>{candidate.name}</MenuItem>)}
          </Select>
        </FormControl>
        <FormControl size="small" sx={{ minWidth: 140 }}>
          <InputLabel id="ultrateam-messages-kind">{t('ultrateam.messages.filterKind')}</InputLabel>
          <Select labelId="ultrateam-messages-kind" label={t('ultrateam.messages.filterKind')} value={kind} onChange={(event) => setKind(String(event.target.value))}>
            <MenuItem value={ALL}>{t('ultrateam.messages.all')}</MenuItem>
            {KINDS.map((candidate) => <MenuItem key={candidate} value={candidate}>{t(`ultrateam.messages.kind.${candidate}` as TranslationKey)}</MenuItem>)}
          </Select>
        </FormControl>
      </Stack>
      {messages.length === 0 && <Typography variant="body2" color="text.secondary">{t('ultrateam.messages.none')}</Typography>}
      {messages.length > 0 && threads.length === 0 && <Typography variant="body2" color="text.secondary">{t('ultrateam.messages.noMatch')}</Typography>}
      <Stack spacing={1} role="list" aria-label={t('ultrateam.tab.messages')}>
        {threads.map((thread) => (
          <Paper key={thread.message.messageId} variant="outlined" sx={{ p: 1, borderRadius: 2 }}>
            {line(thread.message, false)}
            {thread.replies.length > 0 && (
              <Box role="list" aria-label={t('ultrateam.messages.replies', { count: thread.replies.length })}>
                {thread.replies.map((reply) => line(reply, true))}
              </Box>
            )}
          </Paper>
        ))}
      </Stack>
    </Box>
  );
};
