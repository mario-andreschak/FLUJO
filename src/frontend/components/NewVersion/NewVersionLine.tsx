"use client";

import React, { useId, useState } from 'react';
import { Box, Link, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { ReleaseNotes, VersionNews } from '@/shared/types/newVersions';
import { CopyCommand } from './CopyCommand';
import type { KnownNews } from './useVersionNews';

const FLUJO_ON_GITHUB = 'https://github.com/mario-andreschak/FLUJO';
const RELEASES = `${FLUJO_ON_GITHUB}/releases`;

function WhatIsNew({ notes }: { notes: ReleaseNotes[] }) {
  const { t } = useI18n();
  return (
    <Box sx={{ maxHeight: '40vh', overflowY: 'auto', pb: 1 }} tabIndex={0} role="group" aria-label={t('newVersion.whatIsNew')}>
      {notes.map(({ version, changes }) => (
        <Box key={version} sx={{ mb: 1 }}>
          <Typography variant="body2" sx={{ fontWeight: 570 }}>{version}</Typography>
          <Box component="ul" sx={{ m: 0, pl: 2.5 }}>
            {changes.map((change) => <Typography key={change} component="li" variant="body2">{change}</Typography>)}
          </Box>
        </Box>
      ))}
      <Link href={RELEASES} target="_blank" rel="noreferrer" variant="body2">{t('newVersion.allReleases')}</Link>
    </Box>
  );
}

/** What becomes of the chats that work now; nothing while none does. */
export function whatHappensToWork({ working, stopping, asksPassword }: VersionNews, { t, tp }: Pick<ReturnType<typeof useI18n>, 't' | 'tp'>): string {
  return [
    working > 0 && tp('newVersion.chatsAtWork', working),
    working > 0 && asksPassword && t('newVersion.asksPassword'),
    stopping > 0 && tp('newVersion.chatsThatStop', stopping),
  ].filter(Boolean).join(' ');
}

export function useNewsWords({ news, isAway }: { news: VersionNews; isAway: boolean }): string {
  const { t, tp } = useI18n();
  const { currentVersion: current, newest, problem, renewal } = news;
  if (renewal) {
    if (isAway || renewal.step === 'restarting') return t('newVersion.restarting', { version: renewal.version });
    if (renewal.step === 'saving') return `${t('newVersion.saving', { version: renewal.version })} ${t(`storage.notSaved.${renewal.problem}`)}`;
    return [t('newVersion.fetching', { version: renewal.version }), whatHappensToWork(news, { t, tp })].filter(Boolean).join(' ');
  }
  if (problem) return t(`newVersion.problem.${problem.reason}`, { version: problem.version, current });
  if (!newest) return '';
  return newest.version === current ? tp('newVersion.changes', newest.changes ?? 1) : t('newVersion.there', { version: newest.version });
}

/** One calm line: what is newer, how renewing it goes, or why it did not work. "Try again" repeats what did not work. */
export function NewVersionLine({ news, isAway, act, doing, notDone, isNotice = false }: KnownNews & { isNotice?: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const [showsNotes, setShowsNotes] = useState(false);
  const { newest, problem, renewal, command } = news;
  const words = useNewsWords({ news, isAway });
  const mayAct = doing === undefined;
  const isAboutNewest = newest && !(renewal ?? problem)?.isBack;
  const next = problem?.isBack ? news.before && 'back' : news.canRenew && 'renew';

  return (
    <Box component="section" aria-label={t('newVersion.title')} sx={{ px: 2, py: 1, borderRadius: 1.25, bgcolor: 'var(--sunken)', minWidth: 0 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
        <Typography variant="body2" role={problem && !renewal ? 'alert' : 'status'} sx={{ flex: '1 1 260px', minWidth: 0 }}>
          {words}
        </Typography>
        {isAboutNewest && (newest.notes.length > 0 ? (
          <QuietButton aria-expanded={showsNotes} aria-controls={showsNotes ? id : undefined} onClick={() => setShowsNotes(!showsNotes)}>
            {t('newVersion.whatIsNew')}
          </QuietButton>
        ) : (
          <QuietButton href={newest.revision ? `${FLUJO_ON_GITHUB}/commits/${newest.revision}` : RELEASES} target="_blank" rel="noreferrer">
            {t('newVersion.whatIsNew')}
          </QuietButton>
        ))}
        {next && !renewal && (
          <QuietButton disabled={!mayAct} loading={doing === next} onClick={() => void act(next)}>
            {t(problem ? 'newVersion.renewAgain' : 'newVersion.renew')}
          </QuietButton>
        )}
        {renewal && renewal.step !== 'restarting' && !isAway && (
          <QuietButton disabled={!mayAct} loading={doing === 'stop'} onClick={() => void act('stop')}>{t('newVersion.stop')}</QuietButton>
        )}
        {(isNotice || problem) && !renewal && <QuietButton disabled={!mayAct} onClick={() => void act('later')}>{t('newVersion.later')}</QuietButton>}
      </Box>
      {showsNotes && isAboutNewest && newest.notes.length > 0 && <Box id={id}><WhatIsNew notes={newest.notes} /></Box>}
      {notDone && <Typography variant="body2" role="alert" color="error">{t('newVersion.notAnswering')}</Typography>}
      {problem?.detail && !renewal && (
        <Fold title={t('newVersion.details')}>
          <Typography component="pre" variant="body2" sx={{ m: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '30vh', overflowY: 'auto' }}>
            {problem.detail}
          </Typography>
        </Fold>
      )}
      {command && isAboutNewest && !renewal && (!news.canRenew || problem) && <CopyCommand command={command} />}
      {isNotice && news.isFirst && !renewal && (
        <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
          <Typography variant="body2" color="textSecondary">{t('newVersion.looksDaily')}</Typography>
          <QuietButton disabled={!mayAct} onClick={() => void act('say', false)}>{t('newVersion.turnOff')}</QuietButton>
        </Box>
      )}
    </Box>
  );
}
