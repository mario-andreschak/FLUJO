'use client';

import { useEffect, useId, useRef } from 'react';
import { v4 as uuid } from 'uuid';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useIsSmallWindow } from '@/frontend/hooks/useIsSmallWindow';
import { keepInView } from '@/frontend/utils/bringIntoView';
import { StandingView } from './StandingView';
import { useAppViews } from './useAppViews';
import { appViews, changeView, closeView, openView, type ShownCall } from './views';

/** The call whose answer a view shows on the page of its app. */
export type CallOnPage = Omit<ShownCall, 'callId'>;

const heldBy = (holder: string) => appViews.getState().views.find(view => view.heldBy === holder);

const asNewCall = (call: CallOnPage): ShownCall => ({ callId: uuid(), ...call });

/** A view on the page of its app. It goes with the page, unless the person took it elsewhere. */
export function PageView({ serverName, uri, name, call, opens }: {
  serverName: string;
  uri: string;
  name?: string;
  /** The same object as long as it is the same call. */
  call?: CallOnPage;
  /** Without waiting for a click. */
  opens: boolean;
}) {
  const { t } = useI18n();
  const isPhone = useIsSmallWindow();
  const holder = useId();
  const place = useRef<HTMLDivElement>(null);
  const view = useAppViews(({ views }) => views.find(one => one.heldBy === holder));
  const isBeginning = view !== undefined && view.modes === undefined;
  useEffect(() => {
    if (opens) openView({ serverName, uri, name, heldBy: holder, spot: 'page' });
    return () => {
      const held = heldBy(holder);
      if (held) void closeView(held.id);
    };
  }, [serverName, uri, name, holder, opens]);
  useEffect(() => {
    const held = heldBy(holder);
    if (held && call) changeView(held.id, { shown: asNewCall(call) });
  }, [holder, call, opens]);
  useEffect(() => isBeginning ? keepInView(place.current!) : undefined, [isBeginning]);
  if (view) return <div ref={place}><StandingView view={view} fills={false} /></div>;
  return (
    <QuietButton
      onClick={() => openView({ serverName, uri, name, heldBy: holder, spot: 'page', isLarge: isPhone, shown: call && asNewCall(call) })}
    >
      {t('views.open')}
    </QuietButton>
  );
}
