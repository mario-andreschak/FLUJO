'use client';

import { useState, type ClipboardEvent, type MouseEvent } from 'react';
import { Divider, IconButton, Menu, MenuItem, Stack } from '@mui/material';
import MoreHorizRounded from '@mui/icons-material/MoreHorizRounded';
import { v4 as uuid } from 'uuid';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { Field, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { named, problemOf, sharedNameIn, sharedValue, valuesInLines, withPasted, withSecrecy, type ValuePlace, type ValueRow } from './valuesInRows';

interface RowProps {
  row: ValueRow;
  rows: readonly ValueRow[];
  place: ValuePlace;
  canRename: boolean;
  isMissing: boolean;
  onChange: (row: ValueRow) => void;
  onRemove: () => void;
  onPaste: (event: ClipboardEvent<HTMLElement>) => void;
}

function Row({ row, rows, place, canRename, isMissing, onChange, onRemove, onPaste }: RowProps) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const { globalEnvVars } = useStorage();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [isNaming, setIsNaming] = useState(!row.storedName);
  const shared = sharedNameIn(row.value);
  const problem = problemOf(rows, row, place);
  const label = row.name || t('values.newOne');
  const item = (text: string, act: () => void) => (
    <MenuItem key={text} onClick={() => { setAnchor(null); act(); }}>{text}</MenuItem>
  );
  return (
    <Stack component="li" direction="row" spacing={0.5} onPaste={onPaste} sx={{ alignItems: 'flex-end' }}>
      <Stack direction="row" useFlexGap spacing={1.5} sx={{ flex: 1, minWidth: 0, flexWrap: 'wrap', alignItems: 'flex-start', '& > *': { flex: '1 1 180px' } }}>
        {isNaming && (
          <Field
            label={t('values.name')}
            value={row.name}
            autoComplete="off"
            error={problem && t(`values.${problem}`)}
            onChange={event => onChange(named(row, event.target.value.trim(), place))}
          />
        )}
        <Field
          label={isNaming ? t('values.value') : row.name}
          type={row.isSecret && !shared ? 'password' : 'text'}
          autoComplete="off"
          value={shared ? t('values.shared', { name: shared }) : row.value}
          placeholder={row.isSecret && row.kept ? '••••••••' : undefined}
          help={row.isLost ? t('values.typeAgain') : isMissing ? t('values.needed') : undefined}
          onChange={event => {
            const { kept: _kept, ...typed } = row;
            onChange({ ...typed, value: event.target.value, isLost: false });
          }}
          slotProps={{ input: { readOnly: shared !== undefined } }}
        />
      </Stack>
      {!isLookOnly && (
        <IconButton
          aria-label={t('values.more', { name: label })}
          aria-haspopup="menu"
          onClick={(event: MouseEvent<HTMLElement>) => setAnchor(event.currentTarget)}
        >
          <MoreHorizRounded fontSize="small" />
        </IconButton>
      )}
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {shared
          ? item(t('values.typeOne'), () => onChange({ ...row, value: '' }))
          : item(t(row.isSecret ? 'values.showOpenly' : 'values.keepSecret'), () => onChange(withSecrecy(row, !row.isSecret)))}
        {canRename && !isNaming && item(t('values.rename'), () => setIsNaming(true))}
        {Object.keys(globalEnvVars).filter(name => name !== shared)
          .map(name => item(t('values.useShared', { name }), () => {
            const { kept: _kept, ...typed } = row;
            onChange({ ...typed, value: sharedValue(name), isLost: false });
          }))}
        <Divider />
        {item(t('values.remove'), onRemove)}
      </Menu>
    </Stack>
  );
}

/** Named values such as keys and addresses. A stored secret is never shown; it stays until another one is typed. */
export default function ValueRows({ rows, place, canRename = false, canAdd = true, missing = [], onChange }: {
  rows: readonly ValueRow[];
  place: ValuePlace;
  canRename?: boolean;
  canAdd?: boolean;
  /** Names the app cannot do without and nobody has entered yet. */
  missing?: readonly string[];
  onChange: (rows: ValueRow[]) => void;
}) {
  const { t } = useI18n();
  return (
    <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
      {rows.length > 0 && (
        <Stack component="ul" spacing={2} sx={{ listStyle: 'none', m: 0, p: 0, width: '100%' }}>
          {rows.map(row => (
            <Row
              key={row.id}
              row={row}
              rows={rows}
              place={place}
              canRename={canRename}
              isMissing={missing.includes(row.name) && !row.value}
              onChange={next => onChange(rows.map(item => item.id === row.id ? next : item))}
              onRemove={() => onChange(rows.filter(({ id }) => id !== row.id))}
              onPaste={event => {
                const pasted = valuesInLines(event.clipboardData.getData('text'), place);
                if (!pasted) return;
                event.preventDefault();
                onChange(withPasted(rows, row, pasted, place, canAdd));
              }}
            />
          ))}
        </Stack>
      )}
      {canAdd && (
        <QuietButton changes sx={{ ml: -1.5 }} onClick={() => onChange([...rows, { id: uuid(), name: '', value: '', isSecret: false }])}>
          {t(place === 'env' ? 'values.add' : 'values.addHeader')}
        </QuietButton>
      )}
    </Stack>
  );
}
