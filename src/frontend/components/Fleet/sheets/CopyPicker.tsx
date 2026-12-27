'use client';

import { Alert, Checkbox, Stack, Switch, Typography } from '@mui/material';
import Spinner from '@/frontend/components/shared/Spinner';
import { Fold, ItemRow, LongList, QuietButton, SettingRow } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetCopyItem } from '@/shared/types/fleet';
import { itemLabel, sameItem, type LocalItem, type LocalItems } from './localItems';

const KINDS = [
  { key: 'models', title: 'machines.has.models' },
  { key: 'agents', title: 'machines.has.agents' },
  { key: 'personas', title: 'machines.has.memories' },
  { key: 'tools', title: 'machines.has.apps' },
  { key: 'logins', title: 'fleet.copy.logins' },
  { key: 'settings', title: 'fleet.copy.settings' },
] as const satisfies readonly { key: keyof LocalItems; title: TranslationKey }[];

export interface CopyPickerProps {
  /** Null while they are read. */
  items: LocalItems | null;
  value: FleetCopyItem[];
  onChange: (value: FleetCopyItem[]) => void;
  withSecrets: boolean;
  onWithSecretsChange: (value: boolean) => void;
  withMemories: boolean;
  onWithMemoriesChange: (value: boolean) => void;
  /** Opens the machine the copy goes to: a Google sign-in is never copied, but it can be done there. */
  signInThere?: { name: string; open: () => void; busy: boolean };
}

function Note({ children }: { children: string }) {
  return <Typography variant="body2" color="textSecondary" sx={{ mt: 0.5 }}>{children}</Typography>;
}

/** What to copy, one line per kind. */
export default function CopyPicker({
  items, value, onChange, withSecrets, onWithSecretsChange, withMemories, onWithMemoriesChange, signInThere,
}: CopyPickerProps) {
  const { t, formatNumber } = useI18n();
  if (!items) return <Spinner />;
  const isChosen = (entry: LocalItem) => value.some((item) => sameItem(item, entry.item));
  const choose = (entries: readonly LocalItem[], isOn: boolean) => {
    const others = value.filter((item) => !entries.some((entry) => sameItem(entry.item, item)));
    onChange(isOn ? [...others, ...entries.map((entry) => entry.item)] : others);
    if (isOn && entries.some(({ item }) => item.kind === 'login')) onWithSecretsChange(true);
  };
  const notes = {
    models: null,
    agents: null,
    tools: null,
    personas: (
      <SettingRow label={t('fleet.copy.withMemories')} description={t('fleet.copy.personaStays')}>
        {({ id, descriptionId }) => <Switch id={id} checked={withMemories} onChange={(event) => onWithMemoriesChange(event.target.checked)} slotProps={{ input: { 'aria-describedby': descriptionId } }} />}
      </SettingRow>
    ),
    settings: <Note>{t('fleet.copy.settingsNote')}</Note>,
    logins: (
      <>
        {items.logins.some(({ hint }) => hint === 'claude') && <Note>{t('fleet.copy.claudeNote')}</Note>}
        {items.logins.some(({ hint }) => hint === 'codex') && <Note>{t('fleet.copy.codexNote')}</Note>}
        {items.hasAntigravity && (
          <>
            <Note>{t('fleet.copy.antigravityNote')}</Note>
            {signInThere && <QuietButton size="small" sx={{ ml: -1 }} disabled={signInThere.busy} onClick={signInThere.open}>{t('fleet.copy.signInThere', { name: signInThere.name })}</QuietButton>}
          </>
        )}
      </>
    ),
  };
  return (
    <Stack spacing={1}>
      {items.failed.length > 0 && <Alert severity="warning">{t('fleet.copy.someListsFailed')}</Alert>}
      <div>
        {KINDS.map(({ key, title }) => {
          const entries = items[key];
          const chosen = entries.filter(isChosen).length;
          if (entries.length === 0 && !(key === 'logins' && items.hasAntigravity)) return null;
          const kind = t(title);
          return (
            <Fold
              key={key}
              title={chosen > 0
                ? t('machines.copy.chosenOf', { kind, chosen: formatNumber(chosen), count: formatNumber(entries.length) })
                : t('machines.has.count', { kind, count: formatNumber(entries.length) })}
            >
              {entries.length > 1 && (
                <QuietButton size="small" sx={{ ml: -1 }} onClick={() => choose(entries, chosen < entries.length)}>
                  {t(chosen < entries.length ? 'fleet.copy.selectAll' : 'fleet.copy.selectNone')}
                </QuietButton>
              )}
              <LongList main items={entries} itemKey={({ item }) => item.id}>
                {(entry) => (
                  <ItemRow
                    checked={isChosen(entry)}
                    onSelect={() => choose([entry], !isChosen(entry))}
                    leading={<Checkbox size="small" aria-hidden="true" checked={isChosen(entry)} tabIndex={-1} slotProps={{ input: { tabIndex: -1 } }} sx={{ p: 0.5 }} />}
                    primary={itemLabel(entry, t)}
                  />
                )}
              </LongList>
              {notes[key]}
            </Fold>
          );
        })}
      </div>
      <SettingRow label={t('fleet.copy.withSecrets')} description={t('fleet.copy.withSecretsHelp')}>
        {({ id, descriptionId }) => <Switch id={id} checked={withSecrets} onChange={(event) => onWithSecretsChange(event.target.checked)} slotProps={{ input: { 'aria-describedby': descriptionId } }} />}
      </SettingRow>
    </Stack>
  );
}
