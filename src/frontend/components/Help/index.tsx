"use client";

import React, { useEffect } from 'react';
import { Box, Typography } from '@mui/material';
import { useRouter } from 'next/navigation';
import BugReportButton from '@/frontend/components/BugReport/BugReportButton';
import KeyList from '@/frontend/components/shared/KeyList';
import { Fold, PageLayout, QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useBrowserValue } from '@/frontend/hooks/useBrowserValue';
import AskHelper from './AskHelper';
import DiagnosticReport from './DiagnosticReport';
import Feedback from './Feedback';
import { GUIDES } from './guides';
import TourRows from './TourRows';

const RELEASES = 'https://github.com/mario-andreschak/FLUJO/releases';
const readOrigin = () => window.location.origin;
const outside = { target: '_blank', rel: 'noopener noreferrer' } as const;

/** The list of addresses for programs stood here before. Links to its parts lead there. */
function useOldAddresses(): void {
  const router = useRouter();
  useEffect(() => {
    const part = window.location.hash.slice(1);
    if (!part || document.getElementById(part)) return;
    router.replace(`/docs/api#${part}`);
  }, [router]);
}

export default function Help() {
  const { t } = useI18n();
  const origin = useBrowserValue(readOrigin, '');
  useOldAddresses();
  return (
    <PageLayout title={t('help.title')} width={760}>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 4 }}>
      <Section title={t('help.ask.title')} description={t('help.ask.text')} anchor="ask"><AskHelper /></Section>
      <Section title={t('help.guides')} anchor="guides">
        {GUIDES.map(({ title, text, action, href, more }) => (
          <Fold key={title} title={t(title)}>
            <Typography>{t(text)}</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', ml: -1.5, mt: 0.5 }}>
              <QuietButton href={href}>{t(action)}</QuietButton>
              <QuietButton href={more} {...outside}>{t('help.guide.more')}</QuietButton>
            </Box>
          </Fold>
        ))}
      </Section>
      <Section title={t('keys.title')} anchor="keys"><Fold title={t('help.keysOpen')}><KeyList /></Fold></Section>
      <Section title={t('phone.title')} description={t('help.phoneText')} anchor="phone">
        <QuietButton href="/phone" sx={{ ml: -1.5 }}>{t('help.phoneAction')}</QuietButton>
      </Section>
      <Section title={t('help.tour')} anchor="tour"><TourRows /></Section>
      <Section title={t('help.problem')} description={t('help.problemText')} anchor="problem">
        <Box sx={{ ml: -1.5 }}><BugReportButton /></Box>
        <Fold title={t('settings.diagnostics.title')}><DiagnosticReport /></Fold>
      </Section>
      <Section title={t('feedback.title')} description={t('feedback.description')} anchor="feedback"><Feedback /></Section>
      <Section title={t('help.news')} anchor="news">
        <QuietButton href={RELEASES} {...outside} sx={{ ml: -1.5 }}>{t('help.newsAction')}</QuietButton>
      </Section>
      <Section title={t('help.developers')} anchor="developers">
        <Fold title={t('help.developersOpen')}>
          <Typography>{t('docs.baseHelp', { url: `${origin}/v1` })}</Typography>
          <QuietButton href="/docs/api" sx={{ ml: -1.5, mt: 0.5 }}>{t('help.api')}</QuietButton>
        </Fold>
      </Section>
      </Box>
    </PageLayout>
  );
}
