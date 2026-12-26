'use client';

import { useMemo, useState } from 'react';
import { Alert, AlertTitle, Box, Checkbox, Stack, Typography } from '@mui/material';
import { Failed } from '@/frontend/chat/setup/Failed';
import { CutText, Field, Found, LongList, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { renamedSecret, SEARCH_FROM, shownSecretName } from './packageParts';
import type { PrivateText, PrivateTexts } from './usePrivateTexts';

const PLACES_SHOWN = 3;

function OneText({ text, onChange }: { text: PrivateText; onChange: PrivateTexts['change'] }) {
  const { t, tp } = useI18n();
  const places = text.places.slice(0, PLACES_SHOWN).join(', ') + (text.places.length > PLACES_SHOWN ? ', …' : '');
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'flex-start', py: 1 }}>
      <Checkbox checked={Boolean(text.accepted)} onChange={() => onChange(text.ids, { accepted: !text.accepted })} slotProps={{ input: { 'aria-label': text.excerpt } }} />
      <Box sx={{ minWidth: 0, flex: 1 }}>
        <CutText lines={2} sx={{ fontFamily: 'monospace' }}>{text.excerpt}</CutText>
        <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>
          {t(`packages.wizard.kind.${text.kind}`)} · {text.places.length > 1 ? tp('packages.wizard.locations', text.places.length, { locations: places }) : places}
        </Typography>
        {text.accepted && (
          <Box sx={{ mt: 1 }}>
            <Field
              label={t('packages.wizard.secretName')}
              value={shownSecretName(text.suggestedSecretName)}
              onChange={event => onChange(text.ids, { suggestedSecretName: renamedSecret(text.suggestedSecretName, event.target.value) })}
            />
          </Box>
        )}
      </Box>
    </Stack>
  );
}

/** Texts that look private. The chosen ones stay here. */
export default function PrivateTextList({ texts: { texts, isLooking, hasLooked, failed, warnings, look, change, choose }, missing }: { texts: PrivateTexts; missing: string[] }) {
  const { t, formatNumber, formatList } = useI18n();
  const [search, setSearch] = useState('');
  const words = search.trim().toLowerCase();
  const shown = useMemo(
    () => texts.filter(({ excerpt, places, suggestedSecretName }) => [excerpt, ...places, suggestedSecretName].join(' ').toLowerCase().includes(words)),
    [texts, words],
  );
  return (
    <Section title={t('packages.wizard.detectedSecrets')} description={t('packages.wizard.detectedHelp')}>
      {(isLooking || (!hasLooked && failed === undefined)) && <Typography role="status" color="textSecondary">{t('packages.wizard.looking')}</Typography>}
      <Failed reason={failed}>{t('packages.wizard.deriveFailed')}</Failed>
      {failed !== undefined && <QuietButton onClick={() => void look()}>{t('ui.tryAgain')}</QuietButton>}
      {!isLooking && hasLooked && texts.length === 0 && <Typography color="textSecondary">{t('packages.wizard.noDetected')}</Typography>}
      {texts.length > 0 && (
        <>
          {texts.length > SEARCH_FROM && <Field type="search" label={t('packages.wizard.filterSecrets')} value={search} onChange={event => setSearch(event.target.value)} />}
          <Found search={search} count={shown.length} />
          <Stack direction="row" useFlexGap spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap', my: 1 }}>
            <Typography role="status" variant="body2" color="textSecondary" sx={{ flex: '1 1 auto' }}>
              {t('packages.wizard.accepted', { accepted: formatNumber(texts.filter(({ accepted }) => accepted).length), total: formatNumber(texts.length) })}
            </Typography>
            <QuietButton size="small" onClick={() => choose(true)}>{t('packages.wizard.acceptAll')}</QuietButton>
            <QuietButton size="small" onClick={() => choose(false)}>{t('packages.wizard.rejectAll')}</QuietButton>
          </Stack>
          {shown.length === 0
            ? <Typography color="textSecondary">{t('ui.list.nothingFound')}</Typography>
            : <LongList key={words} items={shown} itemKey={({ ids }) => ids[0]}>{text => <OneText text={text} onChange={change} />}</LongList>}
        </>
      )}
      {missing.length > 0 && (
        <Alert severity="warning" sx={{ mt: 1 }}>
          <AlertTitle>{t('packages.wizard.unrecoveredTitle')}</AlertTitle>
          {t('packages.wizard.unrecoveredHelp', { names: formatList(missing.map(shownSecretName)) })}
        </Alert>
      )}
      {warnings.length > 0 && <Alert severity="warning" sx={{ mt: 1 }}>{warnings.map(note => <div key={note}>{note}</div>)}</Alert>}
    </Section>
  );
}
