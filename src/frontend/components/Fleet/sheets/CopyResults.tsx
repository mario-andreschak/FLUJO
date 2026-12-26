'use client';

import { Box, Stack } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { SupportedLocale } from '@/frontend/i18n/locales';
import type { FleetCopyItem, FleetCopyResult, FleetCopyResultItem } from '@/shared/types/fleet';
import FleetProblemAlert from '../FleetProblemAlert';
import { problemWords } from '../problemWords';
import { secretWords } from '../secretWords';
import { itemLabel, sameItem, type LocalItems } from './localItems';

function localItemOf(item: FleetCopyItem, items: LocalItems | null) {
  const all = items ? [...items.models, ...items.agents, ...items.personas, ...items.tools, ...items.logins, ...items.settings] : [];
  return all.find((entry) => sameItem(entry.item, item)) ?? null;
}

/**
 * The note for a copied item in the person's language when the page knows what it means (an Antigravity model, a
 * Claude login); otherwise the server's own words.
 */
function noticeText(entry: FleetCopyResultItem, items: LocalItems | null, t: Translator, locale: SupportedLocale): string | undefined {
  if (!entry.notice) return undefined;
  if (locale === 'en') return entry.notice;
  const hint = localItemOf(entry.item, items)?.hint;
  if (entry.item.kind === 'model' && hint === 'antigravity-cli') return t('fleet.copy.antigravityModelNotice');
  if (hint === 'claude-cli' || hint === 'claude') return t('fleet.copy.claudeNote');
  return entry.notice;
}

/** What happened to each item that was copied to a machine. */
export default function CopyResults({ result, items, machineName, onSignIn, isOpening, onReplace, isReplacing }: {
  result: FleetCopyResult;
  items: LocalItems | null;
  machineName: string;
  onSignIn: () => void;
  isOpening: boolean;
  onReplace: (item: FleetCopyItem) => void;
  isReplacing: boolean;
}) {
  const { t, locale, formatList } = useI18n();
  return (
    <Stack spacing={1.5}>
      {result.problem && <FleetProblemAlert problem={result.problem} />}
      <Box component="ul" aria-label={t('fleet.copy.results')} sx={{ listStyle: 'none', m: 0, mx: -1, p: 0 }}>
        {result.results.map((entry) => {
          const { item, ok, problem, leftOut = [] } = entry;
          const local = localItemOf(item, items);
          const neededBy = entry.neededBy && (localItemOf(entry.neededBy, items) ?? { label: entry.neededBy.id, item: entry.neededBy });
          const needsSignIn = !ok && problem?.code === 'LOGIN_NOT_COPYABLE';
          const isDifferent = !ok && problem?.code === 'KEY_STAYS';
          const name = local?.labelKey ? itemLabel(local, t) : entry.name ?? local?.label ?? item.id;
          const about = [
            neededBy && t('fleet.copy.neededBy', { name: itemLabel(neededBy, t) }),
            noticeText(entry, items, t, locale),
            ok && item.kind === 'persona' && t('fleet.copy.personaStays'),
            item.kind !== 'persona' && leftOut.length > 0 && t('fleet.copy.leftOut', { list: formatList(leftOut.map((secret) => secretWords(secret, t))) }),
            needsSignIn && problem && (problemWords(problem, t, locale).action ?? problemWords(problem, t, locale).title),
            isDifferent && problemWords(problem, t, locale).title,
          ].filter((line): line is string => Boolean(line));
          return (
            <li key={`${item.kind}:${item.id}`}>
              <ItemRow
                primary={name}
                secondary={about.length > 0 && about.map((line) => <Box key={line}>{line}</Box>)}
                state={ok ? <StatusLabel state="done" label={t('fleet.copy.itemDone')} /> : <StatusLabel state={needsSignIn || isDifferent ? 'needs-you' : 'failed'} label={t(needsSignIn ? 'machines.copy.signIn' : isDifferent ? 'machines.copy.different' : 'machines.copy.notCopied')} />}
              />
              {needsSignIn && <QuietButton size="small" disabled={isOpening} onClick={onSignIn}>{t('fleet.copy.signInThere', { name: machineName })}</QuietButton>}
              {isDifferent && <QuietButton size="small" disabled={isReplacing} aria-label={t('fleet.inStep.replaceNamed', { item: name })} onClick={() => onReplace(item)}>{t('fleet.inStep.replace')}</QuietButton>}
              {!ok && !needsSignIn && !isDifferent && problem && <Box sx={{ px: 1 }}><FleetProblemAlert dense problem={problem} /></Box>}
            </li>
          );
        })}
      </Box>
    </Stack>
  );
}
