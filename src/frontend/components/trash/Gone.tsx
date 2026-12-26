'use client';

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { EmptyState, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import Spinner from '@/frontend/components/shared/Spinner';
import { useGone } from '@/frontend/hooks/useGone';
import { trashService } from '@/frontend/services/trash';
import type { GoneKind, GoneThing, MissingInChat } from '@/shared/types/gone';

/** Says that something is gone, by the name it had last. */
export function useGoneWords() {
  const { t } = useI18n();
  return ({ kind, name }: Pick<GoneThing, 'kind' | 'name'>): string => {
    if (!name) return t(`gone.noName.${kind}`);
    return t(kind === 'machine' ? 'gone.machine' : 'gone.deleted', { name });
  };
}

/** The way back for something deleted. Nothing when "Recently deleted" does not have it any more. */
export function BringItBack({ gone: { trashId }, isMain, onBack }: {
  gone: Pick<GoneThing, 'trashId'>;
  isMain?: boolean;
  onBack?: () => unknown;
}) {
  const { t } = useI18n();
  const { isBusy, failed, code, run } = useDoing();
  if (!trashId) return null;
  const way = { loading: isBusy, onClick: () => void run(() => trashService.restore(trashId), onBack), children: t('gone.bringBack') };
  return (
    <>
      {isMain ? <MainButton {...way} /> : <QuietButton changes {...way} />}
      {failed !== undefined && (
        <Typography component="span" role="alert" color="error">
          {t(code === 'PEER_REFUSED' || code === 'NOT_LINKED' ? 'gone.needsInvitation' : 'gone.failed')}
        </Typography>
      )}
    </>
  );
}

/** One line where something deleted is still needed: what is gone, how it goes on meanwhile, and the ways out. */
export function GoneLine({ gone, goesOn, className, onBack, onChoose }: {
  gone: GoneThing;
  goesOn?: ReactNode;
  className?: string;
  onBack?: () => unknown;
  onChoose?: () => void;
}) {
  const { t } = useI18n();
  const wordsOf = useGoneWords();
  return (
    <p className={className} role="status">
      <span>{wordsOf(gone)}{goesOn && <> {goesOn}</>}</span>
      <BringItBack gone={gone} onBack={onBack} />
      {onChoose && <QuietButton changes onClick={onChoose}>{t('gone.chooseOther')}</QuietButton>}
    </p>
  );
}

/** What stands in a chat while something its next answer needs is gone. */
export function MissingInChatLine({ missing, className, onChoose }: { missing: MissingInChat; className?: string; onChoose: () => void }) {
  const { t } = useI18n();
  const { goesOnWith } = missing;
  const goesOn = goesOnWith?.kind === 'ai' ? t('gone.goesOn.ai', { name: goesOnWith.name }) : t(`gone.goesOn.${goesOnWith?.kind ?? 'nobody'}`);
  return <GoneLine gone={missing} goesOn={goesOn} className={className} onChoose={onChoose} />;
}

/** In place of what an address names and what is not here: how it was called, and the way back. */
export function GoneHere({ kind, or, id, isWholePage, back, onBack }: {
  kind: GoneKind;
  /** The address does not say which of the two it is. */
  or?: GoneKind;
  id: string;
  isWholePage?: boolean;
  back?: { label: string; href?: string; onClick?: () => void };
  onBack: () => unknown;
}) {
  const { t, tp, formatDate } = useI18n();
  const wordsOf = useGoneWords();
  const first = useGone(kind, id).gone;
  const second = useGone(or ?? kind, or && id).gone;
  const gone = second?.trashId ? second : first;
  if (!gone) return <Spinner className="after-a-second" />;
  const { trashId, keptUntil, restingAutomations } = gone;
  return (
    <EmptyState
      wholePage={isWholePage}
      title={wordsOf(gone)}
      description={[
        ...(gone.name || trashId ? [trashId && keptUntil ? t('gone.keptUntil', { date: formatDate(keptUntil, { month: 'long', day: 'numeric' }) }) : t('gone.forGood')] : []),
        ...(restingAutomations ? [tp('trash.restingAutomations', restingAutomations, { count: restingAutomations })] : []),
      ].join(' ')}
      action={(
        <>
          <BringItBack gone={gone} isMain onBack={onBack} />
          {back && <QuietButton href={back.href} onClick={back.onClick}>{back.label}</QuietButton>}
        </>
      )}
    />
  );
}
