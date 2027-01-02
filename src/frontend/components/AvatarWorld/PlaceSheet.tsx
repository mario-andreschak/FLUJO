'use client';
import { chooseView } from '@/frontend/appViews/opening';
import { LongList } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useUpToDate } from '@/frontend/hooks/useUpToDate';
import type { TranslationKey } from '@/frontend/i18n';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import type { AvatarWorldObject } from '@/shared/types/avatar';
import type { ChangeTopic } from '@/shared/types/changes';
import { LANDMARK_POSITIONS, PLACE_KINDS, PLACE_ROUTES, usePlaceLabels, type WorldPlace } from './Watershed';
import styles from './world.module.css';

const changedBy: Record<AvatarWorldObject['kind'], ChangeTopic[]> = {
  app: ['connections', 'servers'], artifact: ['chats'], automation: ['automations'], flow: ['agents'], meeting: ['meetings', 'chats'], package: ['agents'], persona: ['personas'],
};

const stateNames: Partial<Record<string, TranslationKey>> = {
  running: 'chat.details.state.working', error: 'chat.details.state.failed', paused: 'chat.details.state.paused',
  completed: 'chat.details.state.done', cancelled: 'chat.details.state.stopped',
};

async function readThings(kind: AvatarWorldObject['kind']): Promise<AvatarWorldObject[]> {
  const response = await fetch(`/api/avatar/world?${new URLSearchParams({ kind })}`);
  if (!response.ok) throw new Error(`Flujo (${response.status})`);
  return (await response.json() as { objects: AvatarWorldObject[] }).objects;
}

/** Everything that stands at one place of the world. */
export default function PlaceSheet({ place, isBusy, onClose, onNavigate, onResource, onTalk, onAction }: {
  place: WorldPlace;
  isBusy: boolean;
  onClose: () => void;
  onNavigate: (path: string) => void;
  onResource: (object: AvatarWorldObject) => void;
  onTalk: (kind: 'flow' | 'persona', object: AvatarWorldObject) => void;
  onAction: () => void;
}) {
  const { t } = useI18n();
  const label = usePlaceLabels()[place];
  const kind = PLACE_KINDS[place];
  const [things, setThings] = useKeyedState<AvatarWorldObject[] | undefined>(kind, undefined);
  const [isUnavailable, setUnavailable] = useKeyedState(kind, false);
  useUpToDate(kind ? changedBy[kind] : [], async () => {
    if (!kind) return true;
    const found = await readThings(kind).catch(() => undefined);
    if (found) setThings(found);
    setUnavailable(!found);
    return found !== undefined;
  }, { of: kind, apartMs: 5_000 });
  return (
    <aside className={styles.placeSheet} data-side={LANDMARK_POSITIONS[place][0] > 55 ? 'left' : 'right'}>
      <div className={styles.sheetHead}>
        <h2>{label}</h2>
        <button onClick={onClose} aria-label={t('world.close')}>×</button>
      </div>
      {kind && !things && <p role="status">{t(isUnavailable ? 'world.unavailable' : 'common.loading')}</p>}
      {things?.length === 0 && <p>{t('world.empty')}</p>}
      <LongList main items={things ?? []} itemKey={({ id }) => id}>
        {object => {
          const { name, state, resource, href, canTalk } = object;
          const says = stateNames[state];
          return (
            <>
              <button className={styles.object} onClick={() => resource ? onResource(object) : onNavigate(href)}>
                <span>◈</span>
                <div><strong>{name}</strong>{says && <small>{t(says)}</small>}</div>
                <span>↗</span>
              </button>
              {canTalk && (kind === 'flow' || kind === 'persona') && (
                <button className={styles.talkIdentity} disabled={isBusy} onClick={() => onTalk(kind, object)}>
                  {t('world.talkTo')} · {name} ↗
                </button>
              )}
            </>
          );
        }}
      </LongList>
      <button className={styles.primary} onClick={() => onNavigate(PLACE_ROUTES[place])}>{t('world.viewAll')} ↗</button>
      {place === 'apps' && <button className={styles.primary} onClick={() => { onAction(); chooseView(); }}>{t('views.choose.title')}</button>}
      {place === 'archive' && <button className={styles.primary} onClick={() => { onAction(); onNavigate(chatAddress()); }}>{t('world.newChat')} ↗</button>}
    </aside>
  );
}
