'use client';

import { useState } from 'react';
import partition from 'lodash/partition';
import { Alert, AlertTitle, Box, Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { Field, Fold, Found, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ImportedMetadata } from '@/shared/types/package/package.import';
import { PART_KINDS, PART_NAMES, PART_OTHERS, PART_TITLES, SEARCH_FROM, type Part, type PartKind } from './packageParts';
import type { PackageContents } from './usePackageContents';

function PartList({ title, parts, chosen, onToggle }: { title: string; parts: Part[]; chosen: string[]; onToggle: (id: string) => void }) {
  const { t } = useI18n();
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const shown = parts.filter(({ label }) => label.toLowerCase().includes(words));
  return (
    <>
      {parts.length > SEARCH_FROM && <Field type="search" label={t('ui.list.search')} value={search} onChange={event => setSearch(event.target.value)} />}
      <Found search={search} count={shown.length} />
      {shown.length === 0 && <Typography color="textSecondary">{t('ui.list.nothingFound')}</Typography>}
      <LongList key={words} items={shown} itemKey={({ id }) => id} label={title}>
        {({ id, label }) => (
          <FormControlLabel
            control={<Checkbox checked={chosen.includes(id)} onChange={() => onToggle(id)} />}
            label={label}
            sx={{ display: 'flex', '& .MuiFormControlLabel-label': { minWidth: 0, overflowWrap: 'anywhere' } }}
          />
        )}
      </LongList>
    </>
  );
}

/** What was chosen when the page opened stands on its own. Everything else is one press away, however much there is. */
function PartsOfKind({ kind, parts, chosen, onToggle }: { kind: PartKind; parts: Part[]; chosen: string[]; onToggle: (id: string) => void }) {
  const { t, formatNumber } = useI18n();
  const [first] = useState(chosen);
  const [others, wanted] = partition(parts, ({ id }) => !first.includes(id));
  const title = t(PART_TITLES[kind]);
  const added = others.filter(({ id }) => chosen.includes(id)).length;
  const more = wanted.length > 0 ? t(PART_OTHERS[kind]) : title;
  return (
    <>
      {wanted.length > 0 && <PartList title={title} parts={wanted} chosen={chosen} onToggle={onToggle} />}
      {(others.length > 0 || wanted.length === 0) && (
        <Fold title={added > 0 ? `${more} (${formatNumber(added)})` : more}>
          <PartList title={more} parts={others} chosen={chosen} onToggle={onToggle} />
        </Fold>
      )}
    </>
  );
}

/** What goes into the package. */
export default function ChooseParts({ contents, onImported }: { contents: PackageContents; onImported: (about: ImportedMetadata) => void }) {
  const { t, tp } = useI18n();
  const { parts, chosen, imported, importProblem, importFile, toggle } = contents;
  const count = (kind: PartKind, word: 'flows' | 'models' | 'servers' | 'plannedExecutions') => tp(`agents.package.${word}`, imported?.selection[kind].length ?? 0);
  return (
    <Stack spacing={2}>
      <Typography color="textSecondary">{t('packages.wizard.selectHelp')}</Typography>
      <Loaded from={parts} failed={t('packages.wizard.partsNotRead')}>
        {all => <Box>{PART_KINDS.map(kind => (
          <PartsOfKind key={`${kind}:${imported ? 'again' : 'first'}`} kind={kind} parts={all[kind]} chosen={chosen[kind]} onToggle={id => toggle(kind, id)} />
        ))}</Box>}
      </Loaded>
      <Box>
        <QuietButton component="label">
          {t('packages.wizard.import')}
          <input
            type="file"
            accept="application/json,.json"
            hidden
            onChange={event => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void importFile(file).then(draft => { if (draft) onImported(draft.metadata); });
            }}
          />
        </QuietButton>
        <Typography variant="body2" color="textSecondary">{t('packages.wizard.importHelp')}</Typography>
      </Box>
      {importProblem && <Alert severity="error">{t(`packages.read.${importProblem}`)}</Alert>}
      {imported && (
        <Alert severity={imported.missing.length > 0 ? 'warning' : 'success'}>
          <AlertTitle>{t('packages.wizard.importedTitle', { name: imported.metadata.name, version: imported.metadata.version })}</AlertTitle>
          {t('packages.wizard.importedSummary', {
            flows: count('flowIds', 'flows'),
            models: count('modelIds', 'models'),
            servers: count('mcpServerNames', 'servers'),
            planned: count('plannedExecutionIds', 'plannedExecutions'),
            secrets: tp('packages.wizard.secretNames', imported.secretNames.length),
          })}
          {imported.missing.length > 0 && (
            <Box sx={{ mt: 1 }}>
              {t('packages.wizard.missingHost')}
              {imported.missing.map(({ type, label }) => <div key={`${type}:${label}`}>{t(PART_NAMES[type])}: {label}</div>)}
            </Box>
          )}
        </Alert>
      )}
    </Stack>
  );
}
