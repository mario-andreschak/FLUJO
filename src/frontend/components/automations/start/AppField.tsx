'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Autocomplete, Link as TextLink, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useAnswer, type Answer } from '@/frontend/hooks/useAnswer';
import { appReason } from '@/frontend/utils/automationText';
import { problemOf, problemsOf, readApps, type App } from './apps';
import NotRead from './NotRead';

interface AppFieldProps {
  app: string;
  onPick: (app: string) => void;
  /** What the chosen app was asked for: its tools, or what it reports. */
  offer: Answer<unknown>;
}

const shownNameOf = ({ name, shownName }: App) => shownName || name;

/** Picks an app and says when one cannot be asked. */
export default function AppField({ app, onPick, offer }: AppFieldProps) {
  const { t } = useI18n();
  const [isListOpen, setIsListOpen] = useState(false);
  const { answer: apps, isFailed, readAgain } = useAnswer('apps', readApps);
  const chosen = app ? apps?.find(({ name }) => name === app) ?? { name: app } : null;
  const listed = useAnswer(isListOpen && apps ? 'problems' : undefined, () => problemsOf(apps ?? []));
  const own = useAnswer(chosen && offer.isFailed ? `${app}:${chosen.disabled}` : undefined, () => problemOf(chosen!));
  const reason = own.answer && appReason(own.answer, app, shownNameOf(chosen!), t);

  return (
    <div>
      <Autocomplete
        loading={!apps && !isFailed}
        loadingText={t('common.loading')}
        noOptionsText={t(isFailed ? 'automations.plan.notRead' : 'ui.list.nothingFound')}
        options={apps ?? []}
        value={chosen}
        onOpen={() => setIsListOpen(true)}
        onClose={() => setIsListOpen(false)}
        getOptionKey={({ name }) => name}
        getOptionLabel={shownNameOf}
        isOptionEqualToValue={(option, value) => option.name === value.name}
        onChange={(_event, picked) => onPick(picked?.name ?? '')}
        renderOption={({ key, ...props }, option) => {
          const problem = option.disabled ? 'app-off' : listed.answer?.get(option.name);
          return (
            <li key={key} {...props}>
              <Stack sx={{ minWidth: 0 }}>
                <Typography sx={{ overflowWrap: 'anywhere' }}>{shownNameOf(option)}</Typography>
                {problem && <Typography variant="body2" color="textSecondary">{appReason(problem, option.name, shownNameOf(option), t).text}</Typography>}
              </Stack>
            </li>
          );
        }}
        renderInput={params => (
          <Field
            {...params}
            label={t('automations.start.app')}
            help={apps?.length === 0 ? <TextLink component={Link} href="/mcp" target="_blank">{t('automations.start.noApps')}</TextLink> : undefined}
          />
        )}
      />
      {isFailed && !apps && <NotRead onAgain={readAgain}>{t('automations.start.appsNotRead')}</NotRead>}
      {offer.isFailed && (own.answer !== undefined || own.isFailed) && (
        <NotRead onAgain={offer.readAgain}>
          {reason ? <>{reason.text}. <TextLink component={Link} href={reason.fix.href} target="_blank">{reason.fix.label}</TextLink></> : t('automations.plan.notRead')}
        </NotRead>
      )}
    </div>
  );
}
