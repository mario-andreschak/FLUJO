import { useEffect, useMemo } from 'react';
import { Box, Popover, Stack, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChatState, ConversationListItem } from '@/shared/types/chatPage';
import { useChatActions, useChatStore } from '../store/react';
import type { GroupBy } from './listEntries';
import type { ListFilter, ListView } from './listView';
import { startOfDay } from './rowFacts';

type Choice = readonly [value: string, name: string];

const groupings: Record<GroupBy, TranslationKey> = {
  day: 'chat.list.filter.day',
  folder: 'chat.list.filter.folder',
  agent: 'chat.list.filter.agent',
  source: 'chat.list.filter.source',
};
const views: Record<NonNullable<ListFilter['view']>, TranslationKey> = {
  active: 'chat.list.filter.active',
  archived: 'chat.list.menu.archived',
  all: 'chat.list.filter.withArchived',
  deleted: 'chat.list.menu.deleted',
};
const states: Record<ChatState, TranslationKey> = {
  'needs-you': 'chat.list.state.needsYou',
  working: 'chat.list.state.working',
  paused: 'chat.list.state.paused',
  failed: 'chat.list.state.failed',
  done: 'chat.list.state.done',
};
export const sources: Record<NonNullable<ConversationListItem['source']>, TranslationKey> = {
  chat: 'chat.list.source.chat',
  schedule: 'chat.list.source.schedule',
  meeting: 'chat.list.source.meeting',
  api: 'chat.list.source.api',
  subflow: 'chat.list.source.subflow',
};

function choicesOf(
  rows: Iterable<ConversationListItem>,
  read: (row: ConversationListItem) => Choice | undefined,
): Choice[] {
  const found = new Map<string, string>();
  for (const row of rows) {
    const choice = read(row);
    if (choice) found.set(...choice);
  }
  return [...found].sort(([, left], [, right]) => left.localeCompare(right));
}

function dayOf(time: number | undefined): string {
  if (time === undefined) return '';
  const day = new Date(time);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}

function timeOf(day: string, daysAgo = 0): number | undefined {
  const time = new Date(`${day}T00:00`).getTime();
  return Number.isNaN(time) ? undefined : startOfDay(time, daysAgo);
}

function Choices({ label, value, choices, any, onChoose }: {
  label: string;
  value: string | undefined;
  choices: readonly Choice[];
  any?: string;
  onChoose: (value: string | undefined) => void;
}) {
  if (!choices.length) return null;
  return (
    <Field
      select
      size="small"
      label={label}
      value={value ?? ''}
      onChange={event => onChoose(event.target.value || undefined)}
      slotProps={{ select: { native: true } }}
    >
      {any !== undefined && <option value="">{any}</option>}
      {choices.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
    </Field>
  );
}

function FilterFields({ view }: { view: ListView }) {
  const { t } = useI18n();
  const store = useChatActions();
  const rows = useChatStore(state => state.rows);
  const more = useChatStore(state => state.list.more);
  const { filter, setFilter } = view;
  const known = useMemo(() => {
    const all = [...rows.values()];
    const named = (name: string | undefined): Choice | undefined => name ? [name, name] : undefined;
    return {
      source: choicesOf(all, row => row.source && !row.parentConversationId
        ? [row.source, t(sources[row.source])] : undefined),
      agent: choicesOf(all, row => named(row.agentName)),
      ai: choicesOf(all, row => named(row.ai)),
      folder: choicesOf(all, row => row.folder && [row.folder.path, row.folder.name]),
      machine: choicesOf(all, row => named(row.machine)),
    };
  }, [rows, t]);
  useEffect(() => { if (more) void store.showMore(); }, [more, rows, store]);

  const choose = (change: ListFilter) => setFilter({ ...filter, ...change });
  const translated = (names: Record<string, TranslationKey>): Choice[] =>
    Object.entries(names).map(([value, name]) => [value, t(name)]);
  const any = t('chat.list.filter.any');

  return (
    <Stack spacing={1.5}>
      <Choices
        label={t('chat.list.filter.groupBy')}
        value={view.by}
        choices={translated(groupings)}
        onChoose={by => view.setBy(by as GroupBy)}
      />
      <Choices
        label={t('chat.list.filter.view')}
        value={filter.view ?? 'active'}
        choices={translated(views)}
        onChoose={value => choose({ view: value === 'active' ? undefined : value as ListFilter['view'] })}
      />
      <Choices
        label={t('chat.list.filter.state')}
        value={filter.state}
        choices={translated(states)}
        any={any}
        onChoose={state => choose({ state: state as ListFilter['state'] })}
      />
      {(['source', 'agent', 'ai', 'folder', 'machine'] as const).map(part => (
        <Choices
          key={part}
          label={t(`chat.list.filter.${part}`)}
          value={filter[part]}
          choices={known[part]}
          any={any}
          onChoose={value => choose({ [part]: value })}
        />
      ))}
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
        <Field
          type="date"
          size="small"
          label={t('chat.list.filter.from')}
          value={dayOf(filter.from)}
          onChange={event => choose({ from: timeOf(event.target.value) })}
        />
        <Field
          type="date"
          size="small"
          label={t('chat.list.filter.to')}
          value={dayOf(filter.to)}
          onChange={event => {
            const next = timeOf(event.target.value, -1);
            choose({ to: next === undefined ? undefined : next - 1 });
          }}
        />
      </Box>
      {!view.isWhole && <QuietButton onClick={view.showEverything}>{t('chat.list.filter.clear')}</QuietButton>}
    </Stack>
  );
}

/** Which chats the list shows and how it puts them together. What is chosen shows at once in the list. */
export function FilterPanel({ anchor, view, onClose }: {
  anchor: HTMLElement | null;
  view: ListView;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Popover
      open={Boolean(anchor)}
      anchorEl={anchor}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      slotProps={{
        paper: { role: 'dialog', 'aria-label': t('chat.list.filter.title'), sx: { p: 2, width: 'min(320px, calc(100vw - 32px))' } },
      }}
    >
      <Typography component="h2" variant="h3" sx={{ mb: 1.5 }}>{t('chat.list.filter.title')}</Typography>
      <FilterFields view={view} />
    </Popover>
  );
}
