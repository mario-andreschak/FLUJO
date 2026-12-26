"use client";

import React, { useState } from 'react';
import { Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAgentPage } from '../AgentContext';
import { useShownSection } from '../useShownSection';
import EarlierVersions from '../EarlierVersions';
import About from './About';
import AiModels from './AiModels';
import Apps from './Apps';
import HowItWorks from './HowItWorks';
import OnItsOwn from './OnItsOwn';
import Suggestions from './Suggestions';
import { useSettingsOptions } from './useSettingsOptions';

export default function Setup({ section }: { section?: string }) {
  const { t } = useI18n();
  const { persona } = useAgentPage().detail;
  const options = useSettingsOptions();
  const [abilitiesShown, setAbilitiesShown] = useState(false);
  useShownSection(section, abilitiesShown);
  return (
    <Stack spacing={4}>
      <Typography color="textSecondary">{t('agentPage.setup.appliesNext')}</Typography>
      <AiModels />
      <About options={options} />
      <HowItWorks opened={section} onShown={setAbilitiesShown} />
      <Apps opened={section} />
      <OnItsOwn options={options} />
      <Suggestions />
      <EarlierVersions updatedAt={persona.updatedAt} />
    </Stack>
  );
}
