"use client";

import React, { useMemo, useState } from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Box,
  Chip,
  Divider,
  Paper,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import ModelTurnJsonPreview from './ModelTurnJsonPreview';
import ChatMessages from './ChatMessages';
import { modelTurnChatMessages, type ModelTurnChat } from './modelTurnChatMessages';
import { AnnotatedHistory } from './DebuggerModelInput';
import { useKeyedState } from './hooks/useKeyedState';
import { ArchivedModelTurnValue, isModelTurnInspection, type ModelTurnView } from '@/frontend/services/chat/modelTurnInspection';

export type ModelTurnInspectorTab = 'canonical' | 'wire' | 'request' | 'archive';

interface ModelTurnInspectorProps {
  snapshot: ModelTurnView;
  conversationId: string;
  tab: ModelTurnInspectorTab;
  onTabChange: (tab: ModelTurnInspectorTab) => void;
}

const bytes = (value: number): string => {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};

interface InvocationParameter {
  name: string;
  value: unknown;
}

interface InvocationView {
  before?: string;
  callee: string;
  parameters: InvocationParameter[];
  argumentSource: string;
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

/**
 * Describe the concrete adapter invocation without repeating diagnostics that
 * happened to be stored beside its arguments. Older Codex archives included a
 * `thread` diagnostic block, for example, although runStreamed only receives
 * input and options.
 */
export function invocationView(snapshot: ModelTurnView): InvocationView {
  const archived = snapshot.sdkRequest instanceof ArchivedModelTurnValue ? snapshot.sdkRequest : undefined;
  const request = archived ? undefined : asRecord(snapshot.sdkRequest);
  const parameter = (name: string) => archived ? archived.child(name) : request?.[name];
  const hasRequest = request || archived?.isObject;
  const operation = snapshot.entry.operation.replace(/\(stream\)$/, '');

  if (snapshot.entry.adapter === 'codex-cli' && hasRequest) {
    const parameters = [
      { name: 'input', value: parameter('input') },
      { name: 'options', value: parameter('options') },
    ];
    return {
      callee: 'thread.runStreamed',
      parameters,
      argumentSource: 'input, options',
    };
  }

  if (snapshot.entry.adapter === 'claude-cli' && hasRequest) {
    return {
      before: 'const prompt = promptStream();',
      callee: 'query',
      parameters: [
        { name: 'prompt', value: parameter('prompt') },
        { name: 'options', value: parameter('options') },
      ],
      argumentSource: '{ prompt, options }',
    };
  }

  if (snapshot.entry.adapter === 'openrouter-media') {
    return {
      callee: 'fetch',
      parameters: [{ name: 'request', value: snapshot.sdkRequest }],
      argumentSource: 'url, { method: "POST", body: JSON.stringify(request) }',
    };
  }

  const root = snapshot.entry.adapter === 'gemini'
    ? 'ai'
    : snapshot.entry.adapter === 'anthropic'
      ? 'client'
      : 'openai';
  return {
    callee: `${root}.${operation}`,
    parameters: [{ name: 'request', value: snapshot.sdkRequest }],
    argumentSource: 'request',
  };
}

function CodeToken({
  name,
  selected,
  onSelect,
}: {
  name: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <Box
      component="button"
      type="button"
      onClick={onSelect}
      aria-label={`Inspect ${name}`}
      aria-pressed={selected}
      sx={{
        appearance: 'none',
        border: 0,
        borderRadius: 0.75,
        px: 0.35,
        py: 0.1,
        mx: 0.1,
        color: selected ? 'primary.contrastText' : 'primary.light',
        bgcolor: selected ? 'primary.main' : 'transparent',
        font: 'inherit',
        cursor: 'pointer',
        '&:hover': { bgcolor: selected ? 'primary.dark' : 'action.selected' },
        '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: 2 },
      }}
    >
      {name}
    </Box>
  );
}

function RequestCodeCanvas({ snapshot }: { snapshot: ModelTurnView }) {
  const invocation = useMemo(() => invocationView(snapshot), [snapshot]);
  const [selectedName, setSelectedName] = useKeyedState(invocation, invocation.parameters[0]?.name ?? 'request');
  const selected = invocation.parameters.find(parameter => parameter.name === selectedName)
    ?? invocation.parameters[0];

  return (
    <Paper variant="outlined" sx={{ overflow: 'hidden' }} data-testid="request-code-canvas">
      <Box sx={{ px: 1.5, py: 1, display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap' }}>
        <Typography variant="subtitle2">Adapter call</Typography>
        <Typography variant="caption" color="text.secondary">
          Click a parameter to inspect the value captured at dispatch.
        </Typography>
      </Box>
      <Divider />
      <Box
        sx={{
          p: 2,
          overflowX: 'auto',
          bgcolor: '#111827',
          color: '#e5e7eb',
          fontFamily: 'var(--font-mono, ui-monospace, monospace)',
          fontSize: 13,
          lineHeight: 1.8,
          whiteSpace: 'pre',
        }}
      >
        {invocation.before && <Box sx={{ color: '#9ca3af' }}>{invocation.before}</Box>}
        <Box component="span" sx={{ color: '#c084fc' }}>const</Box>
        {' response = '}
        <Box component="span" sx={{ color: '#c084fc' }}>await</Box>
        {` ${invocation.callee}(`}
        {invocation.argumentSource === 'input, options' ? (
          <>
            <CodeToken name="input" selected={selectedName === 'input'} onSelect={() => setSelectedName('input')} />
            {', '}
            <CodeToken name="options" selected={selectedName === 'options'} onSelect={() => setSelectedName('options')} />
          </>
        ) : invocation.argumentSource === '{ prompt, options }' ? (
          <>
            {'{ '}
            <CodeToken name="prompt" selected={selectedName === 'prompt'} onSelect={() => setSelectedName('prompt')} />
            {', '}
            <CodeToken name="options" selected={selectedName === 'options'} onSelect={() => setSelectedName('options')} />
            {' }'}
          </>
        ) : invocation.argumentSource.includes('JSON.stringify') ? (
          <>
            {'url, { method: "POST", body: JSON.stringify('}
            <CodeToken name="request" selected={selectedName === 'request'} onSelect={() => setSelectedName('request')} />
            {') }'}
          </>
        ) : (
          <CodeToken name="request" selected={selectedName === 'request'} onSelect={() => setSelectedName('request')} />
        )}
        {');'}
      </Box>
      <Box sx={{ px: 1.5, py: 0.9, bgcolor: 'action.hover', borderTop: 1, borderColor: 'divider' }}>
        <Typography variant="caption" sx={{ fontFamily: 'var(--font-mono, ui-monospace, monospace)', fontWeight: 700 }}>
          {selected?.name}
        </Typography>
      </Box>
      <ModelTurnJsonPreview key={`${snapshot.entry.id}:${selected?.name}`} value={selected?.value} testId="request-parameter-value" />
    </Paper>
  );
}

const noop = () => undefined;

/** Parsed messages per loaded turn, so switching tabs never parses a large archive again. */
const parsedChats = new WeakMap<object, ModelTurnChat | null>();

function readChat(
  source: ArchivedModelTurnValue | ReadonlyArray<unknown> | undefined,
  turn: { id: string; timestamp: number },
  conversationId: string,
): ModelTurnChat | undefined {
  const cached = source ? parsedChats.get(source) : undefined;
  if (cached !== undefined) return cached ?? undefined;
  let chat: ModelTurnChat | undefined;
  try {
    chat = modelTurnChatMessages(source, turn, mediaId => chatService.modelTurnMediaUrl(conversationId, turn.id, mediaId));
  } catch {
    chat = undefined;
  }
  if (source) parsedChats.set(source, chat ?? null);
  return chat;
}

/** Archived messages in the same read-only chat bubbles the live chat uses. */
function ModelTurnBubbles({
  source,
  snapshot,
  conversationId,
  view,
}: {
  source: ArchivedModelTurnValue | ReadonlyArray<unknown> | undefined;
  snapshot: ModelTurnView;
  conversationId: string;
  view: 'canonical' | 'wire';
}) {
  const { t } = useI18n();
  const [display, setDisplay] = useState<'bubbles' | 'annotated'>('bubbles');
  const { id: dispatchId, timestamp } = snapshot.entry;
  const chat = useMemo(
    () => readChat(source, { id: dispatchId, timestamp }, conversationId),
    [conversationId, dispatchId, source, timestamp],
  );
  const provenance = view === 'wire' ? snapshot.provenance ?? [] : [];

  if (!chat) return <ModelTurnJsonPreview value={source} />;

  return (
    <Box data-testid={`model-turn-${view}-bubbles`}>
      {chat.system.length > 0 && (
        <Accordion disableGutters sx={{ mb: 1, boxShadow: 'none', border: 1, borderColor: 'divider', '&:before': { display: 'none' } }}>
          <AccordionSummary expandIcon={<ExpandMoreIcon />} sx={{ minHeight: 36, '& .MuiAccordionSummary-content': { my: 1 } }}>
            <Typography variant="caption"><b>{t('chat.debug.systemMessage')}</b></Typography>
          </AccordionSummary>
          <AccordionDetails sx={{ pt: 0 }}>
            <Box component="pre" sx={{ m: 0, maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '0.75rem', fontFamily: 'inherit' }}>
              {chat.system.join('\n\n')}
            </Box>
          </AccordionDetails>
        </Accordion>
      )}
      {provenance.length > 0 && (
        <ToggleButtonGroup
          size="small"
          exclusive
          value={display}
          onChange={(_event, value: 'bubbles' | 'annotated' | null) => { if (value) setDisplay(value); }}
          sx={{ mb: 1 }}
        >
          <ToggleButton value="bubbles">{t('chat.debug.modelView')}</ToggleButton>
          <ToggleButton value="annotated">{t('chat.debug.fullHistory')}</ToggleButton>
        </ToggleButtonGroup>
      )}
      {provenance.length > 0 && display === 'annotated' ? (
        <AnnotatedHistory provenance={provenance} />
      ) : chat.messages.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ p: 1 }}>
          {t('chat.debug.noConversation')}
        </Typography>
      ) : (
        <ChatMessages
          messages={chat.messages}
          conversationId={`model-turn-${dispatchId}-${view}`}
          onToggleDisabled={noop}
          onSplitConversation={noop}
        />
      )}
    </Box>
  );
}

export default function ModelTurnInspector({
  snapshot,
  conversationId,
  tab,
  onTabChange,
}: ModelTurnInspectorProps) {
  const { entry } = snapshot;

  return (
    <Box data-testid="model-turn-inspector" sx={{ maxWidth: 1100, mx: 'auto', pb: 4 }}>
      <Paper
        data-testid="model-turn-inspector-header"
        variant="outlined"
        sx={{
          position: 'sticky',
          top: 0,
          zIndex: 3,
          mb: 1.5,
          p: 1.25,
          bgcolor: 'background.paper',
          boxShadow: 2,
        }}
      >
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={tab}
            onChange={(_event, value: ModelTurnInspectorTab | null) => value && onTabChange(value)}
            aria-label="Model turn detail"
            sx={{ flexShrink: 0 }}
          >
            <ToggleButton value="canonical">Canonical</ToggleButton>
            <ToggleButton value="wire">Wired</ToggleButton>
            <ToggleButton value="request">Request Detail</ToggleButton>
            {isModelTurnInspection(snapshot) && <ToggleButton value="archive">Original JSON</ToggleButton>}
          </ToggleButtonGroup>
          <Divider orientation="vertical" flexItem sx={{ display: { xs: 'none', sm: 'block' } }} />
          <Typography variant="subtitle2">
            {entry.node.nodeName || entry.node.nodeId}
          </Typography>
          <Chip size="small" label={entry.modelName} variant="outlined" />
          <Chip size="small" label={`${entry.adapter} · ${entry.operation}`} variant="outlined" />
          <Chip
            size="small"
            label={entry.outcome}
            color={entry.outcome === 'completed' ? 'success' : entry.outcome === 'error' ? 'error' : 'default'}
          />
          <Typography variant="caption" color="text.secondary" sx={{ ml: { sm: 'auto' } }}>
            {new Date(entry.timestamp).toLocaleString()}
          </Typography>
        </Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.75 }}>
          Dispatch {entry.attempt} · {entry.canonicalMessageCount} canonical · {entry.wireMessageCount} wire · {entry.mediaCount} media
        </Typography>
      </Paper>

      {snapshot.contextCompaction?.events.map((event, index) => (
        <Alert
          key={`${event.kind}-${index}`}
          severity={event.kind === 'emergency-refit' ? 'warning' : 'info'}
          variant="outlined"
          sx={{ mb: 1 }}
        >
          <b>{event.kind}</b>: {event.reason}
          {event.before !== undefined && event.after !== undefined
            ? ` (${event.before.toLocaleString()} → ${event.after.toLocaleString()} ${event.unit ?? ''})`
            : ''}
          {event.omittedMessages ? ` · ${event.omittedMessages} omitted` : ''}
          {event.truncatedMessages ? ` · ${event.truncatedMessages} truncated` : ''}
        </Alert>
      ))}

      {tab === 'canonical' && (
        <>
          <Alert severity="info" variant="outlined" sx={{ mb: 1.25 }}>
            The canonical node-threaded conversation before provider wire shaping.
          </Alert>
          <ModelTurnBubbles
            view="canonical"
            snapshot={snapshot}
            conversationId={conversationId}
            source={isModelTurnInspection(snapshot) ? snapshot.canonical : snapshot.canonicalMessages}
          />
        </>
      )}

      {tab === 'wire' && (
        <>
          <Alert severity="info" variant="outlined" sx={{ mb: 1.25 }}>
            The final hydrated provider-neutral conversation supplied to the adapter.
          </Alert>
          <ModelTurnBubbles
            view="wire"
            snapshot={snapshot}
            conversationId={conversationId}
            source={isModelTurnInspection(snapshot) ? snapshot.wire : snapshot.genericWire}
          />
        </>
      )}

      {tab === 'archive' && isModelTurnInspection(snapshot) && <ModelTurnJsonPreview value={snapshot.source} />}
      {isModelTurnInspection(snapshot) && snapshot.additionalMetadata && (
        <Alert severity="info">Additional captured metadata is available in Original JSON.</Alert>
      )}

      {tab === 'request' && (
        <Box sx={{ display: 'grid', gap: 1.5 }}>
          {snapshot.media.length > 0 && (
            <Box>
              <Typography variant="subtitle2" sx={{ mb: 0.75 }}>SDK media parameters</Typography>
              <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 1 }}>
                {snapshot.media.map(media => {
                  const src = chatService.modelTurnMediaUrl(conversationId, entry.id, media.id);
                  return (
                    <Paper key={media.parameterPath} variant="outlined" sx={{ p: 1, minWidth: 0 }}>
                      {media.kind === 'image' ? (
                        <Box component="img" src={src} alt={media.parameterPath} sx={{ width: '100%', maxHeight: 220, objectFit: 'contain', borderRadius: 1, bgcolor: 'action.hover' }} />
                      ) : media.kind === 'audio' ? (
                        <Box component="audio" controls src={src} sx={{ width: '100%' }} />
                      ) : media.kind === 'video' ? (
                        <Box component="video" controls src={src} sx={{ width: '100%', maxHeight: 240, borderRadius: 1 }} />
                      ) : (
                        <Typography component="a" href={src} target="_blank" rel="noreferrer" variant="body2">
                          Open archived file
                        </Typography>
                      )}
                      <Typography variant="caption" sx={{ display: 'block', mt: 0.75, overflowWrap: 'anywhere' }}>
                        {media.parameterPath}
                      </Typography>
                      <Typography variant="caption" color="text.secondary">
                        {media.mimeType} · {bytes(media.byteLength)}
                      </Typography>
                    </Paper>
                  );
                })}
              </Box>
            </Box>
          )}
          <RequestCodeCanvas snapshot={snapshot} />
        </Box>
      )}
    </Box>
  );
}

export function ArchivedModelTurnChat({ snapshot, conversationId }: { snapshot: ModelTurnView; conversationId: string }) {
  const [tab, setTab] = useState<ModelTurnInspectorTab>('canonical');
  return <ModelTurnInspector snapshot={snapshot} conversationId={conversationId} tab={tab} onTabChange={setTab} />;
}
