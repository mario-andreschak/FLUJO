'use client';
import type { AvatarWorldSnapshot, AvatarWorldObject } from '@/shared/types/avatar';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { ALL_MEETINGS } from '@/frontend/utils/chatAddresses';
import styles from './world.module.css';

export type WorldPlace = 'models' | 'apps' | 'flows' | 'personas' | 'automations' | 'meetings' | 'packages' | 'archive' | 'settings';
export const PLACE_ROUTES: Record<WorldPlace, string> = { models: '/models', apps: '/mcp', flows: '/flows', personas: '/flows?show=memory', automations: '/automation/triggers', meetings: ALL_MEETINGS, packages: '/flows?new=package', archive: '/chat', settings: '/settings' };
export const LANDMARK_POSITIONS: Record<WorldPlace, [number, number]> = {
  models: [17, 49], apps: [77, 59], flows: [30, 62], automations: [83, 42],
  packages: [72, 76], archive: [43, 77], settings: [87, 78], personas: [65, 49], meetings: [15, 72],
};
export const PLACE_KINDS: Partial<Record<WorldPlace, AvatarWorldObject['kind']>> = { apps: 'app', flows: 'flow', personas: 'persona', automations: 'automation', meetings: 'meeting', archive: 'artifact', packages: 'package' };

export function usePlaceLabels(): Record<WorldPlace, string> {
  const { t } = useI18n();
  return { models: t('world.place.springs'), apps: t('world.place.harbor'), flows: t('world.place.workshop'), personas: t('world.place.residents'), automations: t('world.place.routines'),
    meetings: t('world.place.gathering'), packages: t('world.place.market'), archive: t('world.place.archive'), settings: t('world.place.control') };
}

export default function Watershed({ snapshot, selected, onSelect }: { snapshot: AvatarWorldSnapshot | null; selected: WorldPlace | null; onSelect: (place: WorldPlace) => void }) {
  const { t, formatNumber } = useI18n();
  const labels = usePlaceLabels();
  return <div className={styles.watershed} data-ready={Boolean(snapshot?.workModel?.ready)} aria-label={t('world.world')}>
    {(Object.keys(LANDMARK_POSITIONS) as WorldPlace[]).map(place => {
      const kind = PLACE_KINDS[place];
      const count = kind ? snapshot?.counts[kind] ?? 0 : 0;
      const active = place === 'models' ? snapshot?.workModel?.ready : count > 0;
      return <button key={place} type="button" className={styles.landmark} data-active={Boolean(active)} data-selected={selected === place}
        style={{ left: `clamp(52px,${LANDMARK_POSITIONS[place][0]}%,calc(100% - 52px))`, top: `${LANDMARK_POSITIONS[place][1]}%` }} onClick={() => onSelect(place)} aria-pressed={selected === place}>
        <span className={styles.landmarkTarget} aria-hidden="true" />
        <span>{labels[place]}{count > 0 && <small>{formatNumber(count)}</small>}</span>
      </button>;
    })}
  </div>;
}
