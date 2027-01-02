import { useEffect, useState } from 'react';
import { Box, Checkbox, FormControlLabel, Popover, Stack, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStateFromProp } from '@/frontend/hooks/useResetOnChange';
import { useStayInView } from '@/frontend/hooks/useStayInView';
import type { TranslationKey } from '@/frontend/i18n';
import type { ChatFilterChoices } from '@/shared/types/chatPage';
import { distinctNames } from '@/utils/shared/distinctNames';
import { useChatActions, useChatStore } from '../store/react';
import { stateName } from '../store/stateName';
import type { GroupBy } from '@/shared/chat/chatSections';
import { folderName, sayPeriod, viewNames } from './filterWords';
import { PERIODS, type ListFilter, type ListView } from './listView';
import { dayOf, startOfDay } from '../store/timeWords';
import { sourceNames } from './rowFacts';
import { ForOneself } from '@/frontend/access/LookOnly';

type Choice = readonly [value: string, name: string];

const groupings: Record<GroupBy, TranslationKey> = {
  day: 'chat.list.filter.day',
  folder: 'chat.list.filter.folder',
  agent: 'chat.list.filter.agent',
  source: 'chat.list.filter.source',
  automation: 'chat.list.filter.automation',
};

/** Folders of the same name show where they are. */
function namesOf(
  choices: ChatFilterChoices['folder'] = [],
  chosen?: string,
  nameOf: (value: string) => string = value => value,
): Choice[] {
  const all = chosen && !choices.some(choice => choice.value === chosen)
    ? [...choices, { value: chosen, name: nameOf(chosen) }]
    : choices;
  const names = distinctNames(all.map(choice => ({ ...choice, id: choice.value })), ({ name }) => name, [({ id }) => id]);
  return [...names].sort(([, left], [, right]) => left.localeCompare(right));
}

/** While somebody types a year the field gives years like 0002 and 0020. Those are not meant. */
const isBeingTyped = (day: string) => day.startsWith('0');

/** The field keeps what is typed into it, and hands on every whole day. */
function DayField({ label, time, onDay }: {
  label: string;
  time: number | undefined;
  /** Called with the beginning of the day, or with nothing when the field is empty. */
  onDay: (start: number | undefined) => void;
}) {
  const day = time === undefined ? '' : dayOf(time);
  const [typed, setTyped] = useStateFromProp(day);
  return (
    <Field
      type="date"
      size="small"
      label={label}
      value={typed}
      onChange={event => {
        const next = event.target.value;
        setTyped(next);
        if (!isBeingTyped(next)) onDay(next ? new Date(`${next}T00:00`).getTime() : undefined);
      }}
      onBlur={() => setTyped(day)}
      slotProps={{ htmlInput: { max: '9999-12-31' } }}
    />
  );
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
  const { filter, setFilter } = view;
  const [known, setKnown] = useState<ChatFilterChoices>();
  useEffect(() => {
    const closed = new AbortController();
    void store.ask(store.filterChoices, { signal: closed.signal }).then(setKnown, () => undefined);
    return () => closed.abort();
  }, [store]);

  const sections = useChatStore(state => state.list.sections);
  const groups = [...sections.keys(), 'automations', 'said'];
  const isClosed = (key: string) => view.showsOf(key) === 'none';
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
      <Stack direction="row" spacing={1}>
        <QuietButton size="small" disabled={groups.every(isClosed)} onClick={() => view.closeGroups(groups)}>{t('chat.list.filter.closeAll')}</QuietButton>
        <QuietButton size="small" disabled={!groups.some(isClosed)} onClick={() => view.openGroups(groups)}>{t('chat.list.filter.openAll')}</QuietButton>
      </Stack>
      <FormControlLabel
        control={<Checkbox size="small" checked={view.showsWho} onChange={(_, isChecked) => view.setShowsWho(isChecked)} />}
        label={t('chat.list.filter.who')}
      />
      <Choices
        label={t('chat.list.filter.view')}
        value={filter.view ?? 'active'}
        choices={translated(viewNames)}
        onChoose={value => choose({ view: value === 'active' ? undefined : value as ListFilter['view'] })}
      />
      <Choices
        label={t('chat.list.filter.state')}
        value={filter.state}
        choices={translated(stateName)}
        any={any}
        onChoose={state => choose({ state: state as ListFilter['state'] })}
      />
      <Choices
        label={t('chat.list.filter.source')}
        value={filter.source}
        choices={translated(sourceNames())}
        any={any}
        onChoose={source => choose({ source: source as ListFilter['source'] })}
      />
      {(['agent', 'ai', 'folder', 'machine'] as const).map(part => (
        <Choices
          key={part}
          label={t(`chat.list.filter.${part}`)}
          value={filter[part]}
          choices={namesOf(known?.[part], filter[part], part === 'folder' ? folderName : undefined)}
          any={any}
          onChoose={value => choose({ [part]: value })}
        />
      ))}
      <FormControlLabel
        control={(
          <Checkbox
            size="small"
            checked={filter.only !== undefined}
            onChange={(_, isChecked) => choose({ only: isChecked ? 'with-helpers' : undefined })}
          />
        )}
        label={t('chat.list.filter.withHelpers')}
      />
      <ToggleButtonGroup
        exclusive
        fullWidth
        size="small"
        value={filter.days ?? null}
        aria-label={t('chat.list.filter.period')}
        onChange={(_, days: ListFilter['days'] | null) => choose({ days: days ?? undefined, from: undefined, to: undefined })}
      >
        {PERIODS.map(days => <ToggleButton key={days} value={days}>{sayPeriod(days, { t })}</ToggleButton>)}
      </ToggleButtonGroup>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1 }}>
        <DayField label={t('chat.list.filter.from')} time={filter.from} onDay={from => choose({ from, days: undefined })} />
        <DayField
          label={t('chat.list.filter.to')}
          time={filter.to}
          onDay={start => choose({ days: undefined, to: start === undefined ? undefined : startOfDay(start, -1) - 1 })}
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
  const { action, content } = useStayInView();
  return (
    <ForOneself>
      <Popover
        action={action}
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={onClose}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
        slotProps={{
          paper: { role: 'dialog', 'aria-label': t('chat.list.filter.title'), sx: { width: 'min(320px, calc(100vw - 32px))' } },
        }}
      >
        <Box ref={content} sx={{ p: 2 }}>
          <Typography component="h2" variant="h3" sx={{ mb: 1.5 }}>{t('chat.list.filter.title')}</Typography>
          <FilterFields view={view} />
        </Box>
      </Popover>
    </ForOneself>
  );
}
