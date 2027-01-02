"use client";

import { useState } from 'react';
import { Badge, Box, Checkbox, Chip, FormControlLabel, Popover, Radio, RadioGroup, Stack, Typography } from '@mui/material';
import FilterListRounded from '@mui/icons-material/FilterListRounded';
import SwapVertRounded from '@mui/icons-material/SwapVertRounded';
import { ForOneself } from '@/frontend/access/LookOnly';
import { MoreMenu, QuietButton, SearchField, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Named } from './lens';
import type { ListView } from './useListView';

const PANEL = { width: 'min(320px, calc(100vw - 32px))', p: 2 } as const;
const ROW = { mx: 0, width: '100%', '& .MuiFormControlLabel-label': { flex: 1, minWidth: 0, overflowWrap: 'anywhere' } } as const;

function Panel({ title, anchor, onClose, children }: { title: string; anchor: HTMLElement | null; onClose: () => void; children: React.ReactNode }) {
  return (
    <Popover
      open={anchor !== null}
      anchorEl={anchor}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
      slotProps={{ paper: { role: 'dialog', 'aria-label': title, sx: PANEL } }}
    >
      <Stack spacing={2}>{children}</Stack>
    </Popover>
  );
}

const Heading = ({ id, children }: { id?: string; children: string }) => (
  <Typography id={id} component="h3" variant="body2" color="textSecondary" sx={{ fontWeight: 570, mb: 0.5 }}>{children}</Typography>
);

function OneOf({ title, options, chosen, onChoose }: { title: string; options: readonly Named[]; chosen: string; onChoose: (key: string) => void }) {
  return (
    <div>
      <Heading>{title}</Heading>
      <RadioGroup aria-label={title} value={chosen} onChange={event => onChoose(event.target.value)}>
        {options.map(({ key, label }) => <FormControlLabel key={key} value={key} control={<Radio size="small" />} label={label} sx={ROW} />)}
      </RadioGroup>
    </div>
  );
}

/** Stands above a list: search, what is shown, how it is sorted and put together, and the rest. What people look for most is one press away. */
export default function ListTools<Item>({ view, more }: {
  view: ListView<Item>;
  /** What can be done with the whole list. */
  more: MoreMenuItem[];
}) {
  const { t, formatNumber } = useI18n();
  const [filterAt, setFilterAt] = useState<HTMLElement | null>(null);
  const [orderAt, setOrderAt] = useState<HTMLElement | null>(null);
  return (
    <Box sx={{ mb: 1.5 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
        <SearchField search={view.search} found={view.isNarrowed ? view.shown.length : undefined} onSearch={view.setSearch} sx={{ flex: '1 1 152px', minWidth: 0 }} />
        <MoreMenu label={t('ui.list.more')} items={more} />
      </Stack>
      <ForOneself>
        <Stack direction="row" useFlexGap spacing={0.5} sx={{ flexWrap: 'wrap', alignItems: 'center', mt: 0.75, ml: -1 }}>
          {(view.options.length > 0 || view.pickedCount > 0) && (
            <QuietButton
              size="small"
              aria-haspopup="dialog"
              aria-expanded={filterAt !== null}
              startIcon={<Badge variant="dot" color="primary" invisible={view.pickedCount === 0}><FilterListRounded fontSize="small" /></Badge>}
              onClick={event => setFilterAt(event.currentTarget)}
            >
              {t('ui.list.filter')}
            </QuietButton>
          )}
          <QuietButton size="small" aria-haspopup="dialog" aria-expanded={orderAt !== null} startIcon={<SwapVertRounded fontSize="small" />} onClick={event => setOrderAt(event.currentTarget)}>
            {t('ui.list.arrange')}
          </QuietButton>
          {view.quick.map(({ facet, key, label, count, isPicked }) => (
            <Chip
              key={`${facet}:${key}`}
              label={`${label} ${formatNumber(count)}`}
              aria-pressed={isPicked}
              color={isPicked ? 'primary' : undefined}
              variant={isPicked ? 'filled' : 'outlined'}
              onClick={() => view.toggle(facet, key)}
              onDelete={isPicked ? () => view.toggle(facet, key) : undefined}
            />
          ))}
          {view.pickedCount > 0 && <QuietButton size="small" onClick={view.clear}>{t('ui.list.filter.clear')}</QuietButton>}
        </Stack>
        <Panel title={t('ui.list.filter')} anchor={filterAt} onClose={() => setFilterAt(null)}>
          {view.options.map(facet => (
            <div key={facet.key} role="group" aria-label={facet.label}>
              <Heading>{facet.label}</Heading>
              {facet.options.map(({ key, label, count, isPicked }) => (
                <FormControlLabel
                  key={key}
                  control={<Checkbox size="small" checked={isPicked} onChange={() => view.toggle(facet.key, key)} />}
                  label={<Box component="span" sx={{ display: 'flex', gap: 1, justifyContent: 'space-between' }}><span>{label}</span><Typography component="span" variant="body2" color="textSecondary">{formatNumber(count)}</Typography></Box>}
                  sx={ROW}
                />
              ))}
            </div>
          ))}
          {view.pickedCount > 0 && <QuietButton onClick={view.clear} sx={{ alignSelf: 'flex-start' }}>{t('ui.list.filter.clear')}</QuietButton>}
        </Panel>
        <Panel title={t('ui.list.arrange')} anchor={orderAt} onClose={() => setOrderAt(null)}>
          <OneOf title={t('ui.list.sort')} options={view.sorts} chosen={view.sort.key} onChoose={view.setSort} />
          {view.sort.compare && <FormControlLabel control={<Checkbox size="small" checked={view.isReversed} onChange={(_event, isOn) => view.setReversed(isOn)} />} label={t('ui.list.sort.reversed')} sx={ROW} />}
          <OneOf title={t('ui.list.group')} options={view.groups} chosen={view.group.key} onChoose={view.setGroup} />
        </Panel>
      </ForOneself>
    </Box>
  );
}
