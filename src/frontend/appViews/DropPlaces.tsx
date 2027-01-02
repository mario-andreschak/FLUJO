'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { SIDES, type Side } from './views';
import styles from './views.module.css';

export interface Drop {
  to?: Side | 'window';
  /** In front of the tab of this view; empty behind the last one. */
  before?: string;
}

const contains = ({ left, right, top, bottom }: DOMRect, x: number, y: number) => x >= left && x < right && y >= top && y < bottom;

/** What is below the pointer while somebody pulls a tab: a place among other tabs, a side of the talk, or a window. */
export function dropAt(around: HTMLElement, x: number, y: number): Drop {
  for (const list of around.querySelectorAll<HTMLElement>('[data-side]')) {
    const tabs = [...list.querySelectorAll<HTMLElement>('[data-tab-of]')];
    const over = tabs.find(tab => contains(tab.getBoundingClientRect(), x, y));
    if (!over) continue;
    const { left, width, top, height } = over.getBoundingClientRect();
    const isUpright = over.closest('[data-upright]') !== null;
    const isBehind = isUpright ? y > top + height / 2 : x > left + width / 2;
    const before = isBehind ? tabs[tabs.indexOf(over) + 1] : over;
    return { to: list.dataset.side as Side, before: before?.dataset.tabOf ?? '' };
  }
  const place = [...around.querySelectorAll<HTMLElement>('[data-drop]')].find(element => contains(element.getBoundingClientRect(), x, y));
  return place ? { to: place.dataset.drop as Drop['to'] } : {};
}

/** Shows where a pulled view can go. */
export function DropPlaces({ over }: { over: Drop | undefined }) {
  const { t } = useI18n();
  return (
    <div className={styles.drops} aria-hidden>
      {[...SIDES, 'window' as const].map(place => (
        <div key={place} data-drop={place} data-over={over?.to === place && over.before === undefined || undefined}>{t(`views.place.${place}`)}</div>
      ))}
    </div>
  );
}
