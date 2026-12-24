"use client";

import React, { useLayoutEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Tooltip, useMediaQuery } from '@mui/material';
import BoltOutlined from '@mui/icons-material/BoltOutlined';
import ChevronLeftRounded from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DevicesOutlined from '@mui/icons-material/DevicesOutlined';
import ExtensionOutlined from '@mui/icons-material/ExtensionOutlined';
import HelpOutlineRounded from '@mui/icons-material/HelpOutlineRounded';
import InsertChartOutlinedRounded from '@mui/icons-material/InsertChartOutlinedRounded';
import MemoryOutlined from '@mui/icons-material/MemoryOutlined';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import SmartToyOutlined from '@mui/icons-material/SmartToyOutlined';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import { interceptNavigation } from '@/frontend/utils/navigationGuard';
import { useFrame } from './AppFrame';
import styles from './Sidebar.module.css';

interface Place {
  name: TranslationKey;
  path: string;
  icon: React.ElementType;
}

const places: Place[] = [
  { name: 'frame.agents', path: '/flows', icon: SmartToyOutlined },
  { name: 'frame.automations', path: '/automation/triggers', icon: BoltOutlined },
  { name: 'frame.apps', path: '/mcp', icon: ExtensionOutlined },
  { name: 'frame.models', path: '/models', icon: MemoryOutlined },
  { name: 'frame.machines', path: '/fleet', icon: DevicesOutlined },
];
const morePlaces: Place[] = [
  { name: 'frame.usage', path: '/statistics', icon: InsertChartOutlinedRounded },
  { name: 'frame.settings', path: '/settings', icon: SettingsOutlined },
  { name: 'frame.help', path: '/docs', icon: HelpOutlineRounded },
];

/** A window so low that the places would leave no room for the chats: there they scroll away with them. */
const LOW_WINDOW = '(max-height: 640px)';

/** A click that opens the page here, not in another tab or window. */
export function isPlainClick(event: React.MouseEvent): boolean {
  return !event.defaultPrevented && event.button === 0
    && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** Goes to where the column was scrolled when it was last drawn, and remembers it from now on. */
function keepScrollPlace(scroller: HTMLElement, scrolled: React.RefObject<number>) {
  scroller.scrollTop = scrolled.current;
  const remember = () => { scrolled.current = scroller.scrollTop; };
  scroller.addEventListener('scroll', remember, { passive: true });
  return () => scroller.removeEventListener('scroll', remember);
}

function PlaceLinks({ of, className, iconsOnly, onIcons }: {
  of: Place[];
  className: string;
  /** Without words, which then show on hover and focus. */
  iconsOnly: boolean;
  onIcons: boolean;
}) {
  const { t } = useI18n();
  const frame = useFrame();
  const router = useRouter();
  const pathname = usePathname();
  return (
    <ul className={className}>
      {of.map(({ name, path, icon: Icon }) => (
        <li key={path}>
          <Tooltip title={iconsOnly ? t(name) : ''} placement="right">
            <Link
              href={path}
              className={styles.place}
              aria-current={pathname === path || pathname.startsWith(`${path}/`) ? 'page' : undefined}
              aria-label={iconsOnly ? t(name) : undefined}
              onClick={event => {
                if (!isPlainClick(event)) return;
                if (interceptNavigation(() => router.push(path))) event.preventDefault();
                frame?.done();
              }}
            >
              {onIcons && <Icon aria-hidden />}
              {!iconsOnly && <span>{t(name)}</span>}
            </Link>
          </Tooltip>
        </li>
      ))}
    </ul>
  );
}

export interface SidebarProps {
  /** Beside the name of the program: which workspace this is. */
  workspace: React.ReactNode;
  /** Above the places, for example a button and a search. */
  head: (narrow: boolean) => React.ReactNode;
  /** What was searched for needs the room of the places. */
  isSearching: boolean;
  /** The part that scrolls. It gets the element that does. */
  children: (scroller: HTMLElement | null) => React.ReactNode;
  /** Where the name of the program leads. */
  start: { href: string; onClick: (event: React.MouseEvent) => void };
}

/** What stands in the column at the left: where one is, the pages of FLUJO and the chats. */
export default function Sidebar({ workspace, head, isSearching, children, start }: SidebarProps) {
  const { t } = useI18n();
  const frame = useFrame();
  const isLow = useMediaQuery(LOW_WINDOW, { noSsr: true });
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const narrow = frame?.column === 'narrow';
  const scrolled = frame?.scrolled;

  useLayoutEffect(
    () => scroller && scrolled ? keepScrollPlace(scroller, scrolled) : undefined,
    [scroller, scrolled],
  );

  const list = <PlaceLinks of={places} className={styles.places} iconsOnly={narrow} onIcons />;
  const [foldName, FoldIcon, onFold] = frame?.column === 'away'
    ? [t('ui.close'), CloseRounded, frame.done] as const
    : [t(narrow ? 'frame.unfold' : 'frame.fold'), narrow ? ChevronRightRounded : ChevronLeftRounded, () => frame?.setNarrow(!narrow)] as const;
  const fold = frame && (
    <Tooltip title={foldName} placement="right">
      <button type="button" className={styles.fold} aria-label={foldName} onClick={onFold}>
        <FoldIcon aria-hidden />
      </button>
    </Tooltip>
  );

  if (narrow) {
    return (
      <div className={`${styles.column} ${styles.narrow}`}>
        <div className={styles.top}>{fold}</div>
        <div className={styles.head}>{head(true)}</div>
        <nav aria-label={t('frame.places')}>{list}</nav>
        <nav className={styles.foot} aria-label={t('frame.morePlaces')}>
          <PlaceLinks of={morePlaces} className={styles.places} iconsOnly onIcons />
        </nav>
      </div>
    );
  }

  const nav = !isSearching && <nav aria-label={t('frame.places')}>{list}</nav>;
  return (
    <div className={styles.column}>
      <div className={styles.top}>
        <Link {...start} className={styles.brand} aria-label={t('frame.start')}>
          FLUJO
        </Link>
        <div className={styles.workspace}>{workspace}</div>
        {fold}
      </div>
      <div className={styles.head}>{head(false)}</div>
      {!isLow && nav}
      <div ref={setScroller} className={styles.scroller}>
        {isLow && nav}
        {children(scroller)}
      </div>
      <nav aria-label={t('frame.morePlaces')}>
        <PlaceLinks of={morePlaces} className={styles.foot} iconsOnly={false} onIcons={false} />
      </nav>
    </div>
  );
}
