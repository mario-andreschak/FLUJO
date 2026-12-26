'use client';

import { Box, Stack } from '@mui/material';
import { ItemRow, QuietButton, StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import type { FleetCopyItem, FleetCopyNote, FleetCopyResult, FleetCopyResultItem } from '@/shared/types/fleet';
import FleetProblemAlert from '../FleetProblemAlert';
import { problemWords } from '../problemWords';
import { secretWords } from '../secretWords';
import { itemLabel, sameItem, type LocalItems } from './localItems';

function localItemOf(item: FleetCopyItem, items: LocalItems | null) {
  const all = items ? [...items.models, ...items.agents, ...items.personas, ...items.tools, ...items.logins, ...items.settings] : [];
  return all.find((entry) => sameItem(entry.item, item)) ?? null;
}

const NOTE_WORDS = {
  'claude-login': 'fleet.copy.claudeNote',
  'codex-login': 'fleet.copy.codexSignInThere',
  'codex-shared': 'fleet.copy.codexNote',
  'antigravity-login': 'fleet.copy.antigravityModelNotice',
  'key-needed': 'fleet.copy.keyNeededThere',
} as const satisfies Record<FleetCopyNote['code'], TranslationKey>;

/** What a person should know about a copied item. A FLUJO without codes for it sends its own words. */
export function noteWords({ note, notice }: Pick<FleetCopyResultItem, 'note' | 'notice'>, t: Translator): string | undefined {
  return note && NOTE_WORDS[note.code] ? t(NOTE_WORDS[note.code], 'values' in note ? note.values : undefined) : notice;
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
            noteWords(entry, t),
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
