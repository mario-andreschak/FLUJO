"use client";

import React, { useState } from 'react';
import { Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { ItemRow, LongList, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import { NAMELESS_WEBSITE, PROGRAM_PAGE, type WebsitesAnswer } from '@/shared/types/websites';

const ADDRESS = '/api/websites';
const TOPICS: readonly ChangeTopic[] = ['websites'];
const USUALLY: WebsitesAnswer = { allowed: [], turnedAway: [], needsKey: false };

/** Other websites that may use the agents and AIs, and the last ones that were turned away. */
export default function WebsitesSettings() {
  const { t, formatDate } = useI18n();
  const reading = useReading<WebsitesAnswer>(ADDRESS, request, TOPICS);
  const [said, setSaid] = useState<{ text: string; failed?: boolean }>();

  const nameOf = (website: string) => website === PROGRAM_PAGE ? t('websites.program', { website }) : website;
  const change = (answer: Promise<WebsitesAnswer>, text: string) => answer.then((list) => {
    reading.show(list);
    setSaid({ text });
  }, () => setSaid({ text: t('settings.save.failed'), failed: true }));
  const allow = (website: string) => change(request(ADDRESS, 'POST', { website }), t('websites.nowAllowed', { website: nameOf(website) }));
  const takeBack = (website: string) =>
    change(request(`${ADDRESS}?${new URLSearchParams({ website })}`, 'DELETE'), t('websites.nowTakenBack', { website: nameOf(website) }));

  return (
    <WhenRead from={reading} usually={USUALLY}>
      {({ allowed, turnedAway, needsKey }) => needsKey ? <Typography>{t('websites.needsKey')}</Typography> : (
        <>
          <Typography component="h3" sx={{ fontWeight: 570 }}>{t('websites.turnedAway')}</Typography>
          {turnedAway.length === 0 && <Typography color="textSecondary">{t('websites.noneTurnedAway')}</Typography>}
          <LongList items={turnedAway} itemKey={({ website }) => website} label={t('websites.turnedAway')}>
            {({ website, at }) => {
              const nameless = website === NAMELESS_WEBSITE;
              const when = t('websites.askedLast', { when: formatDate(at, { dateStyle: 'medium', timeStyle: 'short' }) });
              return (
                <ItemRow
                  primary={nameless ? t('websites.nameless') : nameOf(website)}
                  secondary={nameless ? <>{when}<br />{t('websites.namelessHelp')}</> : when}
                  trailing={nameless ? undefined : (
                    <QuietButton size="small" aria-label={t('websites.allowWhat', { website: nameOf(website) })} onClick={() => void allow(website)}>
                      {t('websites.allow')}
                    </QuietButton>
                  )}
                />
              );
            }}
          </LongList>
          <Typography component="h3" sx={{ mt: 2, fontWeight: 570 }}>{t('websites.allowed')}</Typography>
          {allowed.length === 0 && <Typography color="textSecondary">{t('websites.noneAllowed')}</Typography>}
          <LongList items={allowed} itemKey={(website) => website} label={t('websites.allowed')}>
            {(website) => (
              <ItemRow
                primary={nameOf(website)}
                trailing={(
                  <QuietButton size="small" aria-label={t('approvals.takeBackWhat', { what: nameOf(website) })} onClick={() => void takeBack(website)}>
                    {t('approvals.takeBack')}
                  </QuietButton>
                )}
              />
            )}
          </LongList>
          <Typography role={said?.failed ? 'alert' : 'status'} variant="body2" color={said?.failed ? 'error' : 'textSecondary'}>{said?.text}</Typography>
        </>
      )}
    </WhenRead>
  );
}
