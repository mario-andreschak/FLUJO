import type { ElementType } from 'react';
import type { SxProps, Theme } from '@mui/material/styles';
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
import { ADDRESSES_PAGE, ALL_NUMBERS_WIDTH, HELP_PAGE, IMPROVE_PAGE, SETTINGS_PAGE, USAGE_WIDTH } from './pageMargins';

/** What the head of a page says. It stands there from the click on. */
interface Head {
  title: TranslationKey;
  lead?: TranslationKey;
  search?: TranslationKey;
  margins?: SxProps<Theme>;
  width?: number;
}

interface PageInside extends Head {
  path: string;
  /** Above its head a link leads to the page it is in. */
  hasWayUp?: true;
}

/** Its title is the name, when it says no other. */
interface Page extends Partial<Head> {
  name: TranslationKey;
  path: string;
  /** Other addresses that lead to it, or to something in it. */
  others?: string[];
  inside?: PageInside[];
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
    others: ['/personas', '/roles', '/packages'],
    inside: [{ path: '/harness', title: 'harness.title', lead: 'harness.description', margins: IMPROVE_PAGE }],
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
  {
    name: 'frame.usage',
    path: '/statistics',
    width: USAGE_WIDTH,
    inside: [{ path: '/statistics/all', title: 'usage.all', lead: 'usage.all.lead', width: ALL_NUMBERS_WIDTH, hasWayUp: true }],
    icon: InsertChartOutlinedRounded,
    tour: 'nav-statistics',
  },
  { name: 'phone.menu', title: 'phone.title', path: '/phone', icon: PhoneAndroidRounded, tour: 'nav-phone', isForOthers: true },
  {
    name: 'frame.settings',
    path: '/settings',
    search: 'settings.search',
    margins: SETTINGS_PAGE,
    icon: SettingsOutlined,
    tour: 'nav-settings',
  },
  {
    name: 'frame.help',
    title: 'help.title',
    path: '/docs',
    margins: HELP_PAGE,
    inside: [{ path: '/docs/api', title: 'docs.title', lead: 'docs.description', margins: ADDRESSES_PAGE, hasWayUp: true }],
    icon: HelpOutlineRounded,
    tour: 'nav-docs',
  },
];

const allPlaces = [...places, ...morePlaces];

/** What is fetched before it is opened, the likely ones first. */
export const PAGES_AHEAD = [START, ...allPlaces.map(({ path }) => path)];

const otherPages: Page[] = [
  { name: 'frame.world', path: '/world' },
];

export const isAt = ({ path, others = [], inside = [] }: Page, pathname: string): boolean =>
  [path, ...others, ...inside.map(page => page.path)].some(address => pathname === address || pathname.startsWith(`${address}/`));

/** Start and the chats are none of these. */
export const pageAt = (pathname: string): Page | undefined => [...allPlaces, ...otherPages].find(page => isAt(page, pathname));

/** The head of exactly this address. The world has none, and nobody knows before what stands above one agent. */
export function headAt(pathname: string): Head & { up?: { title: TranslationKey; path: string } } | undefined {
  const place = allPlaces.find(page => isAt(page, pathname));
  if (!place) return undefined;
  const { name, path, others = [], inside = [], ...head } = place;
  const own = { title: name, ...head };
  if ([path, ...others].includes(pathname)) return own;
  const found = inside.find(one => one.path === pathname);
  return found && { ...found, up: found.hasWayUp && { title: own.title, path } };
}
