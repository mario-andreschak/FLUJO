'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Autocomplete, Link as TextLink, Stack, Typography } from '@mui/material';
import { Field } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { appReason } from '@/frontend/utils/automationText';
import { problemOf, readApps, readStatuses, type App } from './apps';
import NotRead from './NotRead';

interface AppFieldProps {
  app: string;
  onPick: (app: string) => void;
  /** What the chosen app was asked for: its tools, or what it reports. */
  offer: Pick<Reading<object>, 'failure' | 'readAgain'>;
}

const shownNameOf = ({ name, shownName }: App) => shownName || name;

/** Picks an app and says when one cannot be asked. */
export default function AppField({ app, onPick, offer }: AppFieldProps) {
  const { t } = useI18n();
  const [isListOpen, setIsListOpen] = useState(false);
  const { value: apps, failure, readAgain } = useReading('apps', readApps, ['servers']);
  const chosen = app ? apps?.find(({ name }) => name === app) ?? { name: app } : null;
  const listed = useReading(isListOpen ? 'list' : null, readStatuses, ['servers', 'connections']);
  const own = useReading(chosen && offer.failure ? app : null, readStatuses, ['servers', 'connections']);
  const problem = chosen && problemOf(chosen, own.value);
  const reason = problem && appReason(problem, app, shownNameOf(chosen), t);
  const hadProblem = useRef<string>(undefined);
  useEffect(() => {
    if (problem) {
      hadProblem.current = app;
      return;
    }
    if (hadProblem.current === app && offer.failure && own.value) {
      hadProblem.current = undefined;
      void offer.readAgain();
    }
  }, [app, problem, offer, own.value]);

  return (
    <div>
      <Autocomplete
        loading={!apps && !failure}
        loadingText={t('common.loading')}
        noOptionsText={t(failure ? 'automations.plan.notRead' : 'ui.list.nothingFound')}
        options={apps ?? []}
        value={chosen}
        onOpen={() => setIsListOpen(true)}
        onClose={() => setIsListOpen(false)}
        getOptionKey={({ name }) => name}
        getOptionLabel={shownNameOf}
        isOptionEqualToValue={(option, value) => option.name === value.name}
        onChange={(_event, picked) => onPick(picked?.name ?? '')}
        renderOption={({ key, ...props }, option) => {
          const problem = problemOf(option, listed.value);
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
      {Boolean(failure) && !apps && <NotRead onAgain={readAgain}>{t('automations.start.appsNotRead')}</NotRead>}
      {Boolean(offer.failure && (own.value !== undefined || own.failure)) && (
        <NotRead onAgain={offer.readAgain}>
          {reason ? <>{reason.text}. <TextLink component={Link} href={reason.fix.href} target="_blank">{reason.fix.label}</TextLink></> : t('automations.plan.notRead')}
        </NotRead>
      )}
    </div>
  );
}
