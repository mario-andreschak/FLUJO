"use client";

import React, { useMemo, useState } from 'react';
import {
  Box, Typography, Chip, Paper, ToggleButtonGroup, ToggleButton,
  Accordion, AccordionSummary, AccordionDetails,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { PROVENANCE_PREVIEW_LENGTH, type ModelInputSnapshot, type WireStatus, type ModelInputProvenanceEntry } from '@/shared/types/execution/modelInput';
import { QuietButton } from '@/frontend/components/ui';
import { chatService } from '@/frontend/services/chat';
import { FlujoChatMessage } from '@/shared/types/chat';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { ContextCompactionDiagnostic } from '@/shared/types/contextCompaction';

/**
 * Conversation-aware "Model Input" viewer for the Visual Debugger (issue #153).
 *
 * Because of FLUJO's wire-shaping optimizations — conversation folding
 * (outputMode), inputMode scoping, and handoff/tool-call stripping — the message
 * list the model actually receives differs from the persisted conversation. This
 * component surfaces, for one Process-node model call:
 *   - the resolved SYSTEM message (prominent, collapsible),
 *   - the exact WIRE conversation the model sees,
 *   - a toggle to an ANNOTATED full-history view that marks which messages were
 *     folded / scoped-out / handoff-stripped, and why.
 *
 * It renders `DebugStep.modelInput` (a ModelInputSnapshot) which is derived from
 * the same pipeline functions the runtime uses, so what is shown is faithful.
 */

type ChipColor = 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning';

const STATUS_META: Record<WireStatus, { color: ChipColor }> = {
  'system': { color: 'secondary' },
  'sent': { color: 'success' },
  'folded': { color: 'warning' },
  'scoped-out': { color: 'info' },
  'handoff-stripped': { color: 'default' },
  'summarized': { color: 'secondary' },
  'visually-archived': { color: 'primary' },
  'emergency-stripped': { color: 'error' },
  'content-truncated': { color: 'warning' },
};

function roleColor(role: string): ChipColor {
  switch (role) {
    case 'system': return 'secondary';
    case 'user': return 'primary';
    case 'assistant': return 'success';
    case 'tool': return 'info';
    default: return 'default';
  }
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    try { return JSON.stringify(content, null, 2); } catch { return String(content); }
  }
  if (content == null) return '';
  try { return JSON.stringify(content, null, 2); } catch { return String(content); }
}

const contentPre: React.CSSProperties = {
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  margin: 0,
  fontSize: '0.75rem',
  fontFamily: 'inherit',
};

/**
 * One-line summary of how the persisted history maps onto the wire the model
 * receives (shared by the inspector accordion and the #162 Conversation
 * section so both read identically).
 */
export function wireSummary(
  counts: ModelInputSnapshot['counts'],
  t?: Translator,
): string {
  if (t) {
    return [
      t('chat.debug.summary', { history: counts.threaded, sent: counts.sent }),
      counts.folded ? t('chat.debug.foldedCount', { count: counts.folded }) : '',
      counts.scopedOut ? t('chat.debug.scopedCount', { count: counts.scopedOut }) : '',
      counts.handoffStripped ? t('chat.debug.handoffCount', { count: counts.handoffStripped }) : '',
      counts.summarized ? t('chat.debug.summarizedCount', { count: counts.summarized }) : '',
      counts.visuallyArchived ? t('chat.debug.visuallyArchivedCount', { count: counts.visuallyArchived }) : '',
      counts.emergencyStripped ? t('chat.debug.emergencyStrippedCount', { count: counts.emergencyStripped }) : '',
      counts.contentTruncated ? t('chat.debug.contentTruncatedCount', { count: counts.contentTruncated }) : '',
    ].filter(Boolean).join(' · ');
  }
  return `${counts.threaded} in history → ${counts.sent} sent`
    + (counts.folded ? ` · ${counts.folded} folded` : '')
    + (counts.scopedOut ? ` · ${counts.scopedOut} scoped out` : '')
    + (counts.handoffStripped ? ` · ${counts.handoffStripped} handoff-stripped` : '')
    + (counts.summarized ? ` · ${counts.summarized} summarized` : '')
    + (counts.visuallyArchived ? ` · ${counts.visuallyArchived} visually archived` : '')
    + (counts.emergencyStripped ? ` · ${counts.emergencyStripped} emergency-stripped` : '')
    + (counts.contentTruncated ? ` · ${counts.contentTruncated} content-truncated` : '');
}

/** One message row in the wire view (or annotated history). */
const MessageRow: React.FC<{
  role: string;
  content: string;
  toolCallNames?: string[];
  status?: WireStatus;
  faded?: boolean;
  children?: React.ReactNode;
}> = ({ role, content, toolCallNames, status, faded, children }) => {
  const { t } = useI18n();
  const showStatus = status && status !== 'sent' && status !== 'system';
  const localizedRole = role === 'user'
    ? t('chat.messages.you')
    : role === 'assistant'
      ? t('chat.messages.agent')
      : role === 'tool'
        ? t('chat.messages.tool')
        : role === 'system'
          ? t('chat.messages.system')
          : role;
  const statusLabel = status ? ({
    system: t('chat.debug.status.system'),
    sent: t('chat.debug.status.sent'),
    folded: t('chat.debug.status.folded'),
    'scoped-out': t('chat.debug.status.scoped'),
    'handoff-stripped': t('chat.debug.status.handoff'),
    summarized: t('chat.debug.status.summarized'),
    'visually-archived': t('chat.debug.status.visuallyArchived'),
    'emergency-stripped': t('chat.debug.status.emergencyStripped'),
    'content-truncated': t('chat.debug.status.contentTruncated'),
  } satisfies Record<WireStatus, string>)[status] : '';
  return (
    <Paper
      variant="outlined"
      sx={{
        p: 1,
        mb: 0.75,
        opacity: faded ? 0.55 : 1,
        borderStyle: faded ? 'dashed' : 'solid',
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.5, flexWrap: 'wrap' }}>
        <Chip size="small" label={localizedRole} color={roleColor(role)} variant="outlined" />
        {toolCallNames && toolCallNames.length > 0 && (
          <Chip
            size="small"
            variant="outlined"
            label={`🔧 ${toolCallNames.join(', ')}`}
            sx={{ maxWidth: '100%' }}
          />
        )}
        {showStatus && (
          <Chip size="small" color={STATUS_META[status!].color} label={statusLabel} />
        )}
      </Box>
      {content.trim().length > 0 ? (
        <pre style={contentPre}>{content}</pre>
      ) : (
        <Typography variant="caption" color="textSecondary">{t('chat.debug.noText')}</Typography>
      )}
      {children}
    </Paper>
  );
};

/** A row of the annotated history. It starts with the beginning of its message and gets the rest from the chat on request. The system message is not in the chat: it is shown whole above the history. */
function HistoryRow({ entry, conversationId }: { entry: ModelInputProvenanceEntry; conversationId?: string }) {
  const { t } = useI18n();
  const [whole, setWhole] = useState<string | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const preview = entry.preview ?? '';
  const isCut = whole === null && preview.length >= PROVENANCE_PREVIEW_LENGTH;
  const id = isCut && entry.status !== 'system' ? entry.id : undefined;
  const showWhole = async (chatId: string, messageId: string) => {
    setHasFailed(false);
    try {
      setWhole(textOf((await chatService.getMessage(chatId, messageId)).content));
    } catch {
      setHasFailed(true);
    }
  };
  return (
    <MessageRow
      role={entry.role}
      content={whole ?? (isCut ? `${preview}…` : preview)}
      toolCallNames={entry.toolCallNames}
      status={entry.status}
      faded={!['sent', 'system', 'content-truncated'].includes(entry.status)}
    >
      {id && conversationId ? (
        <QuietButton size="small" onClick={() => void showWhole(conversationId, id)}>{t('chat.debug.wholeMessage')}</QuietButton>
      ) : null}
      {hasFailed ? <Typography role="alert" variant="caption" color="error" sx={{ display: 'block' }}>{t('chat.debug.wholeMessageGone')}</Typography> : null}
    </MessageRow>
  );
}

/**
 * Annotated full-history view: the entire threaded history with per-message
 * provenance badges (folded / scoped-out / handoff-stripped). Extracted so the
 * regular chat's model-input view can offer it as the "Full history (annotated)"
 * companion to the real-chat wire render.
 */
export const AnnotatedHistory: React.FC<{ provenance: ModelInputProvenanceEntry[]; conversationId?: string }> = ({ provenance, conversationId }) => {
  const { t } = useI18n();
  return <Box>
    <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mb: 0.5 }}>
      {t('chat.debug.historyHelp')}
    </Typography>
    {provenance.map((p: ModelInputProvenanceEntry, i: number) => (
      <HistoryRow key={p.id ?? `hist-${i}`} entry={p} conversationId={conversationId} />
    ))}
    {provenance.some((p) => p.status !== 'sent' && p.status !== 'system') && (
      <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mt: 1 }}>
        {t('chat.debug.badgeHelp')}
      </Typography>
    )}
  </Box>;
};

export const ContextCompactionPanel: React.FC<{
  diagnostic?: ContextCompactionDiagnostic;
}> = ({ diagnostic }) => {
  const { t } = useI18n();
  if (!diagnostic?.events.length) return null;
  return (
    <Paper variant="outlined" sx={{ p: 1, mb: 1, borderColor: 'warning.main' }}>
      <Typography variant="caption" sx={{ display: 'block', fontWeight: 700, mb: 0.5 }}>
        {t('chat.debug.contextCompaction')}
      </Typography>
      {diagnostic.events.map((event, index) => (
        <Box key={`${event.kind}-${index}`} sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center', mb: 0.5 }}>
          <Chip size="small" color={event.kind === 'emergency-refit' ? 'error' : 'warning'} label={event.kind} />
          {event.before !== undefined && event.after !== undefined && (
            <Chip size="small" variant="outlined" label={`${event.before.toLocaleString()} → ${event.after.toLocaleString()} ${event.unit ?? ''}`} />
          )}
          {event.omittedMessages ? <Chip size="small" variant="outlined" label={t('chat.debug.omittedMessages', { count: event.omittedMessages })} /> : null}
          {event.truncatedMessages ? <Chip size="small" variant="outlined" label={t('chat.debug.truncatedMessages', { count: event.truncatedMessages })} /> : null}
          <Typography variant="caption" color="text.secondary">{event.reason}</Typography>
        </Box>
      ))}
    </Paper>
  );
};

const DebuggerModelInput: React.FC<{ modelInput: ModelInputSnapshot }> = ({ modelInput }) => {
  const { t, tp } = useI18n();
  const [view, setView] = useState<'wire' | 'annotated'>('wire');

  const { systemMessage, wireMessages, provenance, counts, inputMode, contextCompaction } = modelInput;

  // The wire view shows non-system messages (the system message gets its own
  // prominent block above).
  const wireBody = useMemo(
    () => (wireMessages || []).filter((m) => m.role !== 'system'),
    [wireMessages],
  );

  const summary = wireSummary(counts, t);

  return (
    <Box sx={{ p: 1 }}>
      {/* Summary + input mode */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, flexWrap: 'wrap', mb: 1 }}>
        <Typography variant="caption" color="textSecondary">{summary}</Typography>
        {inputMode && inputMode !== 'full-history' && (
          <Chip size="small" variant="outlined" label={`inputMode: ${inputMode}`} />
        )}
      </Box>

      <ContextCompactionPanel diagnostic={contextCompaction} />

      {/* Resolved system message — prominent, collapsible. */}
      <Accordion defaultExpanded sx={{ boxShadow: 'none', '&:before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: '36px', '& .MuiAccordionSummary-content': { margin: '8px 0' } }}>
          <Typography variant="caption"><b>{t('chat.debug.systemMessage')}</b></Typography>
        </AccordionSummary>
        <AccordionDetails sx={{ p: 0 }}>
          {systemMessage && systemMessage.content.trim().length > 0 ? (
            <Paper variant="outlined" sx={{ p: 1, maxHeight: 260, overflowY: 'auto' }}>
              <pre style={contentPre}>{systemMessage.content}</pre>
            </Paper>
          ) : (
            <Typography variant="caption" color="textSecondary">{t('chat.debug.noSystem')}</Typography>
          )}
        </AccordionDetails>
      </Accordion>

      {/* View toggle: what the model sees vs annotated full history. */}
      <ToggleButtonGroup
        size="small"
        exclusive
        value={view}
        onChange={(_e, v) => { if (v) setView(v); }}
        sx={{ my: 1 }}
      >
        <ToggleButton value="wire">{t('chat.debug.modelView')}</ToggleButton>
        <ToggleButton value="annotated">{t('chat.debug.fullHistory')}</ToggleButton>
      </ToggleButtonGroup>

      {view === 'wire' ? (
        <Box>
          <Typography variant="caption" color="textSecondary" sx={{ display: 'block', mb: 0.5 }}>
            {tp('chat.debug.wireConversation', wireBody.length)}
          </Typography>
          {wireBody.length === 0 ? (
            <Typography variant="body2" color="textSecondary">
              {t('chat.debug.noConversation')}
            </Typography>
          ) : (
            wireBody.map((m: FlujoChatMessage, i: number) => (
              <MessageRow
                key={m.id ?? `wire-${i}`}
                role={m.role as string}
                content={textOf(m.content)}
                toolCallNames={
                  m.role === 'assistant' && Array.isArray(m.tool_calls)
                    ? m.tool_calls
                        .map((tc) => (tc.type === 'function' ? tc.function.name : undefined))
                        .filter((n): n is string => !!n)
                    : undefined
                }
              />
            ))
          )}
        </Box>
      ) : (
        <AnnotatedHistory provenance={provenance} />
      )}
    </Box>
  );
};

export default DebuggerModelInput;
