'use client';

import { useState } from 'react';
import isEmpty from 'lodash/isEmpty';
import omitBy from 'lodash/omitBy';
import { Stack, Typography } from '@mui/material';
import { AppsChooser, appsWords, ToolsChooser, useAppsText } from '@/frontend/chat/setup/AppsChooser';
import { useHasControl } from '@/frontend/components/shared/setup/controls';
import { Field, Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { AutomationDraft } from './automationDraft';

type Given = NonNullable<AutomationDraft['given']>;

const NO_APPS: NonNullable<Given['apps']> = [];

/** The apps and instructions it works with, as a chat has them. */
export default function GivenPart({ draft: { given, flowId, modelId }, onChange }: {
  draft: AutomationDraft;
  onChange: (changes: Partial<AutomationDraft>) => void;
}) {
  const { t } = useI18n();
  const [app, setApp] = useState<{ server: string; name: string }>();
  const { apps = NO_APPS, instructions = '' } = given ?? {};
  useHasControl('given.apps', 'given.instructions');
  const change = (next: Given) => {
    const changed = omitBy({ ...given, ...next }, isEmpty);
    onChange({ given: isEmpty(changed) ? undefined : changed });
  };
  const isAgent = Boolean(flowId);
  const wordsOfApps = appsWords(isAgent, modelId);
  const appsText = useAppsText(apps) ?? t(wordsOfApps.none);
  return (
    <Stack spacing={2}>
      <Fold title={t('automations.form.choice', { what: t('chat.setup.apps'), chosen: appsText })}>
        {app ? (
          <>
            <QuietButton onClick={() => setApp(undefined)}>{t('ui.back')}</QuietButton>
            <Typography component="h4">{app.name}</Typography>
            <ToolsChooser server={app.server} apps={apps} onChange={next => change({ apps: next })} />
          </>
        ) : (
          <AppsChooser apps={apps} help={t(isAgent ? 'automations.form.appsHelpOfAgent' : wordsOfApps.help)} onChange={next => change({ apps: next })} onTools={setApp} />
        )}
      </Fold>
      <Field
        multiline
        minRows={4}
        maxRows={24}
        label={t('chat.setup.instructions')}
        placeholder={t('chat.setup.instructionsExample')}
        help={t(isAgent ? 'automations.form.instructionsHelpOfAgent' : 'automations.form.instructionsHelp')}
        value={instructions}
        onChange={({ target }) => change({ instructions: target.value })}
      />
    </Stack>
  );
}
