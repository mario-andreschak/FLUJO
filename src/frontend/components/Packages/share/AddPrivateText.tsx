'use client';

import { useMemo, useState } from 'react';
import { MenuItem, Stack, Typography } from '@mui/material';
import { Loaded } from '@/frontend/components/shared/Loaded';
import { useReading } from '@/frontend/hooks/useReading';
import { CutText, Field, Fold, Found, ItemRow, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { getPackageService, type PackageSelection } from '@/frontend/services/packages';
import { buildManualProposal, SECRET_KINDS, type SecretKind, type SecretProposal } from '@/shared/types/package/secretProposal';

/** The texts of what is shared, to choose the private one from. */
function TextsToChoose({ selection, onChoose }: { selection: PackageSelection; onChoose: (text: string) => void }) {
  const { t } = useI18n();
  const all = useReading(JSON.stringify(selection), () => getPackageService().scanTargets(selection));
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  return (
    <Loaded from={all} failed={t('packages.wizard.candidatesFailed')}>
      {texts => {
        const shown = texts.filter(({ text, location }) => `${text} ${location}`.toLowerCase().includes(words));
        return (
          <Stack spacing={1}>
            <Field type="search" label={t('packages.wizard.searchValues')} value={search} onChange={event => setSearch(event.target.value)} />
            <Found search={search} count={shown.length} />
            {shown.length === 0 && <Typography color="textSecondary">{t('ui.list.nothingFound')}</Typography>}
            <LongList key={words} items={shown} itemKey={({ location, text }) => `${location}:${text}`} label={t('packages.wizard.pickApp')}>
              {({ text, location }) => <ItemRow onSelect={() => onChoose(text)} primary={<CutText lines={2}>{text}</CutText>} secondary={location} />}
            </LongList>
          </Stack>
        );
      }}
    </Loaded>
  );
}

/** A text FLUJO did not find by itself. */
export default function AddPrivateText({ selection, onAdd }: { selection: PackageSelection; onAdd: (proposal: SecretProposal) => void }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<SecretKind>('other');
  const [isWrong, setWrong] = useState(false);
  const [isChoosing, setChoosing] = useState(false);
  const add = () => {
    const proposal = buildManualProposal({ excerpt: text, secretName: name, kind });
    setWrong(!proposal);
    if (!proposal) return;
    onAdd(proposal);
    setText('');
    setName('');
    setKind('other');
  };
  return (
    <Fold title={t('packages.wizard.manualTitle')}>
      <Stack spacing={2}>
        <Field
          label={t('packages.wizard.valueRedact')}
          help={t('packages.wizard.manualHelp')}
          error={isWrong && t('packages.wizard.manualInvalid')}
          value={text}
          onChange={event => { setText(event.target.value); setWrong(false); }}
        />
        <Fold title={t('packages.wizard.pickApp')} open={isChoosing} onToggle={setChoosing}>
          <TextsToChoose selection={selection} onChoose={chosen => { setText(chosen); setWrong(false); setChoosing(false); }} />
        </Fold>
        <Field label={t('packages.wizard.secretName')} value={name} onChange={event => setName(event.target.value)} />
        <Field select label={t('packages.wizard.kind')} value={kind} onChange={event => setKind(event.target.value as SecretKind)}>
          {SECRET_KINDS.map(one => <MenuItem key={one} value={one}>{t(`packages.wizard.kind.${one}`)}</MenuItem>)}
        </Field>
        <QuietButton onClick={add} sx={{ alignSelf: 'flex-start' }}>{t('packages.wizard.add')}</QuietButton>
      </Stack>
    </Fold>
  );
}
