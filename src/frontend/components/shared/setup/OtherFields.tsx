'use client';

import { useState, type ReactNode } from 'react';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import { ActionIcon } from '@/frontend/components/shared/actionIcons';
import { Facts, Field, Fold, MainButton, QuietButton } from '@/frontend/components/ui';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useHasControl, useShownControls } from './controls';
import FieldEditor from './FieldEditor';
import { changesOfOpenPart, editorFor, openPart, pathText, recordIn, savedFieldsOf, valueAt, valueIn, withValueAt, type Places, type SavedField } from './savedFields';

interface FieldsProps {
  /** As it stands in the file. */
  saved: object;
  places: Places;
  /** Of fields in the file itself, `undefined` to take one out. A change inside a field hands over the whole field. */
  onChange: (changes: Record<string, unknown>) => void;
}

const store = ({ saved, onChange }: FieldsProps, path: readonly string[], value: unknown) => {
  const [field] = path;
  onChange({ [field]: withValueAt(saved, path, value)[field] });
};

const isLong = ({ as }: NonNullable<SavedField['editor']>) => as === 'text' || as === 'data' || as === 'lines';
const WHOLE_ROW = { gridColumn: '1 / -1' };
const Grid = ({ children }: { children: ReactNode }) => (
  <Box sx={{ display: 'grid', gap: 2.5, gridTemplateColumns: 'repeat(auto-fill, minmax(min(260px, 100%), 1fr))', alignItems: 'start' }}>{children}</Box>
);

const InFile = ({ children }: { children: string }) => <Box component="code" sx={{ fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{children}</Box>;

function Offered({ field, ...props }: FieldsProps & { field: SavedField }) {
  const { t } = useI18n();
  const editor = field.editor!;
  const name = pathText(field.path);
  return (
    <Box sx={isLong(editor) ? WHOLE_ROW : { minWidth: 0 }}>
      <FieldEditor
        editor={editor}
        label={editor.label ? t(editor.label) : name}
        help={<>{editor.help && <>{t(editor.help)} </>}{editor.label && <InFile>{name}</InFile>}</>}
        value={field.value}
        onChange={value => store(props, field.path, value)}
      />
    </Box>
  );
}

/** Chosen fields at the place where they belong. */
export function SavedFields({ names, ...props }: FieldsProps & { names: readonly string[] }) {
  const fields = savedFieldsOf(props.saved, props.places, new Set()).filter(({ path }) => names.includes(pathText(path)));
  useHasControl(...names);
  return <Grid>{fields.map(field => <Offered key={pathText(field.path)} {...props} field={field} />)}</Grid>;
}

/** What is there although nobody offers it: it can be changed, and taken out. */
function Found({ field, onRemove, ...props }: FieldsProps & { field: SavedField; onRemove: () => void }) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [editor] = useState(() => editorFor(field.value));
  const name = pathText(field.path);
  const isText = editor.as === 'words' || editor.as === 'text';
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'flex-start', minWidth: 0, ...(isLong(editor) ? WHOLE_ROW : {}) }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <FieldEditor
          editor={editor}
          label={name}
          value={field.value}
          onChange={value => { if (value !== undefined) store(props, field.path, value); else if (isText) store(props, field.path, ''); }}
        />
      </Box>
      {!isLookOnly && <IconButton aria-label={t('setup.remove', { name })} onClick={onRemove} sx={{ mt: 3.25 }}><ActionIcon.Delete fontSize="small" /></IconButton>}
    </Stack>
  );
}

function FoundGroup({ title, about, fields, onRemove, ...props }: FieldsProps & { title: string; about: string; fields: readonly SavedField[]; onRemove: (field: SavedField) => void }) {
  if (fields.length === 0) return null;
  return (
    <Box role="group" aria-label={title}>
      <Typography component="h4" variant="h4">{title}</Typography>
      <Typography variant="body2" color="textSecondary" sx={{ mb: 1.5 }}>{about}</Typography>
      <Grid>{fields.map(field => <Found key={pathText(field.path)} {...props} field={field} onRemove={() => onRemove(field)} />)}</Grid>
    </Box>
  );
}

/** For what a newer FLUJO, a program or a file knows and this window does not. With `into` it is added inside that field. */
function AddField({ saved, places, onChange, onAdded, into }: FieldsProps & { onAdded: (path: string) => void; into?: string }) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const field = name.trim();
  const outer = into === undefined ? undefined : places[into];
  const placesHere = typeof outer === 'object' && 'inside' in outer ? outer.inside : places;
  const place = Object.hasOwn(placesHere, field) ? placesHere[field] : undefined;
  const path = into === undefined ? [field] : [into, field];
  const problem = !field ? undefined
    : place === 'kept' || place === 'secret' ? t('setup.add.kept')
      : valueAt(saved, path) !== undefined ? t('setup.add.there') : undefined;
  const add = () => {
    store({ saved, places, onChange }, path, valueIn(text));
    onAdded(pathText(path));
    setName('');
    setText('');
  };
  return (
    <Fold title={t('setup.add')}>
      <Stack spacing={2} sx={{ pt: 1.5, alignItems: 'flex-start' }}>
        <Field label={t('setup.add.name')} value={name} error={problem} onChange={event => setName(event.target.value)} />
        <Field label={t('setup.add.value')} help={t('setup.add.valueHelp')} multiline maxRows={10} value={text} onChange={event => setText(event.target.value)} />
        <QuietButton changes disabled={!field || problem !== undefined || !text.trim()} onClick={add}>{t('common.add')}</QuietButton>
      </Stack>
    </Fold>
  );
}

/** All of it as one text, also what stands deep inside a setting. */
function WholeFile({ saved, places, onChange }: FieldsProps) {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const [isOpen, setIsOpen] = useState(false);
  const [typed, setTyped] = useState<string>();
  const own = openPart(saved, places);
  const read = typed === undefined ? own : recordIn(typed);
  const save = () => {
    if (!read) return;
    onChange(changesOfOpenPart(saved, read, places));
    setTyped(undefined);
  };
  return (
    <Fold title={t('setup.file')} open={isOpen} onToggle={next => { setIsOpen(next); setTyped(undefined); }}>
      <Stack spacing={2} sx={{ pt: 1.5 }}>
        <Field
          multiline
          minRows={6}
          maxRows={24}
          label={t('setup.file.label')}
          help={t('setup.file.help')}
          error={read ? undefined : t('setup.wrongData')}
          value={typed ?? JSON.stringify(own, null, 2)}
          slotProps={{ htmlInput: { sx: { fontFamily: 'monospace' }, spellCheck: false, readOnly: isLookOnly } }}
          onChange={event => setTyped(event.target.value)}
        />
        {typed !== undefined && (
          <Stack direction="row" spacing={1}>
            <MainButton disabled={!read} onClick={save}>{t('setup.file.save')}</MainButton>
            <QuietButton onClick={() => setTyped(undefined)}>{t('common.cancel')}</QuietButton>
          </Stack>
        )}
      </Stack>
    </Fold>
  );
}

const factOf = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value);

/** What can be read and not changed. */
export function FixedFields({ saved, places }: Pick<FieldsProps, 'saved' | 'places'>) {
  const { t } = useI18n();
  const fixed = savedFieldsOf(saved, places, useShownControls()).filter(({ kind }) => kind === 'kept' || kind === 'secret');
  return <Facts facts={fixed.map(({ path, value, kind }) => ({ label: <InFile>{pathText(path)}</InFile>, value: kind === 'secret' ? t('setup.secret') : factOf(value) }))} />;
}

/** Everything the file holds that has no control of its own in this window, so two things that work differently never look the same. */
export default function OtherFields({ into, ...props }: FieldsProps & { into?: string }) {
  const { t } = useI18n();
  const fields = savedFieldsOf(props.saved, props.places, useShownControls());
  const [removed, setRemoved] = useState<SavedField>();
  const [added, setAdded] = useState<readonly string[]>([]);
  const only = (kind: SavedField['kind']) => fields.filter(field => field.kind === kind);
  const offered = only('offered');
  const unknown = only('unknown');
  const isAdded = ({ path }: SavedField) => added.includes(pathText(path));
  const hasFixed = fields.some(({ kind }) => kind === 'kept' || kind === 'secret');
  const remove = (field: SavedField) => {
    store(props, field.path, undefined);
    setRemoved(field);
  };
  return (
    <Stack spacing={3}>
      <FoundGroup {...props} title={t('setup.unknown')} about={t('setup.unknown.about')} fields={unknown.filter(field => !isAdded(field))} onRemove={remove} />
      <FoundGroup {...props} title={t('setup.idle')} about={t('setup.idle.about')} fields={only('idle')} onRemove={remove} />
      {offered.length > 0 && <Grid>{offered.map(field => <Offered key={pathText(field.path)} {...props} field={field} />)}</Grid>}
      <FoundGroup {...props} title={t('setup.add.new')} about={t('setup.add.new.about')} fields={unknown.filter(isAdded)} onRemove={remove} />
      <div role="status">
        {removed && (
          <Typography variant="body2" color="textSecondary">
            {t('setup.removed', { name: pathText(removed.path) })}{' '}
            <QuietButton size="small" onClick={() => { store(props, removed.path, removed.value); setRemoved(undefined); }}>{t('ui.undo')}</QuietButton>
          </Typography>
        )}
      </div>
      <div>
        <AddField {...props} into={into} onAdded={path => setAdded(paths => [...paths, path])} />
        <WholeFile {...props} />
        {hasFixed && (
          <Fold title={t('setup.kept')}>
            <Box sx={{ pt: 1 }}><FixedFields saved={props.saved} places={props.places} /></Box>
          </Fold>
        )}
      </div>
    </Stack>
  );
}
