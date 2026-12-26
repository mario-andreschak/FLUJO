import type { ElementType } from 'react';
import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import DashboardCustomizeOutlined from '@mui/icons-material/DashboardCustomizeOutlined';
import HelpOutlineRounded from '@mui/icons-material/HelpOutlineRounded';
import InsertChartOutlinedRounded from '@mui/icons-material/InsertChartOutlinedRounded';
import MonitorRounded from '@mui/icons-material/MonitorRounded';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import PhoneAndroidRounded from '@mui/icons-material/PhoneAndroidRounded';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import type { TranslationKey } from '@/frontend/i18n';
import type { WorkspaceRight } from '@/shared/types/accounts';

interface Page {
  name: TranslationKey;
  path: string;
  /** Other addresses that lead to it, or to something in it. */
  others?: string[];
}

export interface Place extends Page {
  icon: ElementType;
  /** What the tour points at. */
  tour: string;
  /** How FLUJO comes onto another device: a small sign among the words, and gone where FLUJO was opened from a home screen. */
  isForOthers?: true;
  /** Only people with this right can open it. */
  needs?: WorkspaceRight;
}

export const places: Place[] = [
  {
    name: 'frame.agents',
    path: '/flows',
    others: ['/personas', '/roles', '/packages', '/harness'],
    icon: PersonOutlineRounded,
    tour: 'nav-flows',
  },
  {
    name: 'frame.automations',
    path: '/automation/triggers',
    others: ['/automation/waves', '/waves', '/executions'],
    icon: AccessTimeRounded,
    tour: 'nav-executions',
  },
  { name: 'frame.apps', path: '/mcp', icon: DashboardCustomizeOutlined, tour: 'nav-mcp' },
  { name: 'frame.models', path: '/models', icon: AutoAwesomeOutlined, tour: 'nav-models' },
  { name: 'frame.machines', path: '/fleet', icon: MonitorRounded, tour: 'nav-fleet', needs: 'installation' },
];

export const morePlaces: Place[] = [
  { name: 'frame.usage', path: '/statistics', icon: InsertChartOutlinedRounded, tour: 'nav-statistics' },
  { name: 'phone.menu', path: '/phone', icon: PhoneAndroidRounded, tour: 'nav-phone', isForOthers: true },
  { name: 'frame.settings', path: '/settings', icon: SettingsOutlined, tour: 'nav-settings' },
  { name: 'frame.help', path: '/docs', icon: HelpOutlineRounded, tour: 'nav-docs' },
];

const otherPages: Page[] = [
  { name: 'frame.world', path: '/world' },
];

export const isAt = ({ path, others = [] }: Page, pathname: string): boolean =>
  [path, ...others].some(address => pathname === address || pathname.startsWith(`${address}/`));

/** Start and the chats have no name of their own. */
export const nameOfPage = (pathname: string): TranslationKey | undefined =>
  [...places, ...morePlaces, ...otherPages].find(page => isAt(page, pathname))?.name;
