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
import { START } from '@/frontend/utils/chatAddresses';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { HELP_PAGE, SETTINGS_PAGE, USAGE_WIDTH, type WIDE_PAGE } from './pageMargins';

interface Page {
  name: TranslationKey;
  path: string;
  /** Other addresses that lead to it, or to something in it. */
  others?: string[];
  /** What its head says, which stands there from the click on. */
  title?: TranslationKey;
  lead?: TranslationKey;
  search?: TranslationKey;
  margins?: typeof WIDE_PAGE | typeof SETTINGS_PAGE;
  width?: number;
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
  { name: 'frame.apps', title: 'apps.title', lead: 'apps.lead', path: '/mcp', icon: DashboardCustomizeOutlined, tour: 'nav-mcp' },
  { name: 'frame.models', lead: 'aiModels.lead', path: '/models', icon: AutoAwesomeOutlined, tour: 'nav-models' },
  { name: 'frame.machines', path: '/fleet', icon: MonitorRounded, tour: 'nav-fleet', needs: 'installation' },
];

export const morePlaces: Place[] = [
  { name: 'frame.usage', path: '/statistics', width: USAGE_WIDTH, icon: InsertChartOutlinedRounded, tour: 'nav-statistics' },
  { name: 'phone.menu', title: 'phone.title', path: '/phone', icon: PhoneAndroidRounded, tour: 'nav-phone', isForOthers: true },
  {
    name: 'frame.settings',
    path: '/settings',
    search: 'settings.search',
    margins: SETTINGS_PAGE,
    icon: SettingsOutlined,
    tour: 'nav-settings',
  },
  { name: 'frame.help', title: 'help.title', path: '/docs', margins: HELP_PAGE, icon: HelpOutlineRounded, tour: 'nav-docs' },
];

/** What is fetched before it is opened, the likely ones first. */
export const PAGES_AHEAD = [START, ...[...places, ...morePlaces].map(({ path }) => path)];

const otherPages: Page[] = [
  { name: 'frame.world', path: '/world' },
];

export const isAt = ({ path, others = [] }: Page, pathname: string): boolean =>
  [path, ...others].some(address => pathname === address || pathname.startsWith(`${address}/`));

/** Start and the chats are none of these. */
export const pageAt = (pathname: string): Page | undefined =>
  [...places, ...morePlaces, ...otherPages].find(page => isAt(page, pathname));
