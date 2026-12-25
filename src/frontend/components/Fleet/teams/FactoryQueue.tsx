'use client';

import { useState } from 'react';
import { Box, Link, Stack, Typography } from '@mui/material';
import { Field, GrowingList, ItemRow, MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { FactoryFleet } from '@/shared/types/factoryFleets';
import type { Ask } from './FactorySettings';
import type { FactoryChange } from './useFactoryRequests';

/** The issues in the order they are taken: the set order first, then the others on the board. */
function queueOf(team: FactoryFleet): number[] {
  const first = team.controls?.['set-priority']?.issues ?? team.intake?.priority ?? [];
  const others = team.board.tasks.flatMap(({ issue, column }) => (issue && column !== 'done' ? [issue] : []));
  return [...new Set([...first, ...others])];
}

/** What the team takes next. A new order is asked for at once and shown while it is on its way. */
export default function FactoryQueue({ team, changes, ask }: { team: FactoryFleet; changes: readonly FactoryChange[]; ask: Ask }) {
  const { t } = useI18n();
  const [typed, setTyped] = useState('');
  const { controls = {}, repo, intake } = team;
  const order = changes.findLast(({ kind, finishedAt }) => kind === 'set-priority' && !finishedAt)?.fields.issues ?? queueOf(team);
  const isHeld = intake?.paused === 'on request';
  const intakeKind = isHeld ? 'resume-intake' : 'pause-intake';
  const mayOrder = controls['set-priority']?.available;
  const addressOf = (issue: number) => (repo ? `https://github.com/${repo}/issues/${issue}` : undefined);
  const titleOf = (issue: number) => team.board.tasks.find((task) => task.issue === issue)?.title;

  const put = (issue: number, at: number) => {
    const next = order.filter((entry) => entry !== issue);
    next.splice(at, 0, issue);
    void ask('set-priority', { issues: next }, t('ultrateam.fleet.kind.set-priority'));
  };
  const first = Number(typed);

  return (
    <Stack spacing={1}>
      {isHeld && <Typography variant="body2" color="textSecondary">{t('ultrateam.fleet.intakeHeld')}</Typography>}
      {order.length === 0 && <Typography variant="body2" color="textSecondary">{t('ultrateam.fleet.queueEmpty')}</Typography>}
      <Box sx={{ mx: -1 }}>
        <GrowingList items={order}>
          {(issue, index) => {
            const address = addressOf(issue);
            return (
              <li key={issue}>
                <ItemRow
                  primary={titleOf(issue) ?? `#${issue}`}
                  secondary={address ? <Link href={address} target="_blank" rel="noopener noreferrer">#{issue}</Link> : `#${issue}`}
                  trailing={mayOrder && (
                    <MoreMenu
                      label={t('machines.more', { name: `#${issue}` })}
                      items={[
                        ...(index > 0 ? [
                          { key: 'first', label: t('ultrateam.fleet.queuePut'), onSelect: () => put(issue, 0) },
                          { key: 'earlier', label: t('machines.factory.earlier'), onSelect: () => put(issue, index - 1) },
                        ] : []),
                        ...(index < order.length - 1 ? [{ key: 'later', label: t('machines.factory.later'), onSelect: () => put(issue, index + 1) }] : []),
                      ]}
                    />
                  )}
                />
              </li>
            );
          }}
        </GrowingList>
      </Box>
      {mayOrder && (
        <Stack component="form" spacing={0.5} onSubmit={(event) => { event.preventDefault(); put(first, 0); setTyped(''); }}>
          <Field size="small" inputMode="numeric" label={t('ultrateam.fleet.queueFirst')} value={typed} onChange={(event) => setTyped(event.target.value.replace(/\D/g, ''))} />
          <Box sx={{ textAlign: 'right' }}><QuietButton type="submit" size="small" disabled={!first}>{t('ultrateam.fleet.queuePut')}</QuietButton></Box>
        </Stack>
      )}
      {controls.addWork && (
        <Typography variant="body2" color="textSecondary">
          {t('ultrateam.fleet.addWork', { label: controls.addWork.label })}{' '}
          {repo && <Link href={`https://github.com/${repo}/issues/new?labels=${encodeURIComponent(controls.addWork.label)}`} target="_blank" rel="noopener noreferrer">{t('ultrateam.fleet.addIssue')}</Link>}
        </Typography>
      )}
      {controls[intakeKind]?.available && (
        <div><QuietButton size="small" sx={{ ml: -1 }} onClick={() => { void ask(intakeKind, {}, t(`ultrateam.fleet.kind.${intakeKind}`)); }}>{t(`ultrateam.fleet.kind.${intakeKind}`)}</QuietButton></div>
      )}
    </Stack>
  );
}
