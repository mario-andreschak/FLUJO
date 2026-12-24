import type { ElementType } from 'react';
import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import DashboardCustomizeOutlined from '@mui/icons-material/DashboardCustomizeOutlined';
import HelpOutlineRounded from '@mui/icons-material/HelpOutlineRounded';
import InsertChartOutlinedRounded from '@mui/icons-material/InsertChartOutlinedRounded';
import MonitorRounded from '@mui/icons-material/MonitorRounded';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import type { TranslationKey } from '@/frontend/i18n';

interface Page {
  name: TranslationKey;
  path: string;
  /** Other addresses that lead to it, or to something in it. */
  others?: string[];
}

export interface Place extends Page {
  /** Pages of this place that its own page has no way to yet. They stand under it while one is there. */
  within?: Page[];
  icon: ElementType;
  /** What the tour points at. */
  tour: string;
}

export const places: Place[] = [
  {
    name: 'frame.agents',
    path: '/flows',
    within: [
      { name: 'frame.withMemory', path: '/personas' },
      { name: 'roles.title', path: '/roles' },
      { name: 'harness.title', path: '/harness' },
      { name: 'packages.page.title', path: '/packages' },
    ],
    icon: PersonOutlineRounded,
    tour: 'nav-flows',
  },
  {
    name: 'frame.automations',
    path: '/automation/triggers',
    others: ['/executions'],
    within: [{ name: 'waves.title', path: '/automation/waves', others: ['/waves'] }],
    icon: AccessTimeRounded,
    tour: 'nav-executions',
  },
  { name: 'frame.apps', path: '/mcp', icon: DashboardCustomizeOutlined, tour: 'nav-mcp' },
  { name: 'frame.models', path: '/models', icon: AutoAwesomeOutlined, tour: 'nav-models' },
  { name: 'frame.machines', path: '/fleet', icon: MonitorRounded, tour: 'nav-fleet' },
];

export const morePlaces: Place[] = [
  { name: 'frame.usage', path: '/statistics', icon: InsertChartOutlinedRounded, tour: 'nav-statistics' },
  { name: 'frame.settings', path: '/settings', icon: SettingsOutlined, tour: 'nav-settings' },
  { name: 'frame.help', path: '/docs', icon: HelpOutlineRounded, tour: 'nav-docs' },
];

const otherPages: Page[] = [
  { name: 'chat.list.new', path: '/chat' },
  { name: 'meetings.title', path: '/meetings' },
  { name: 'chat.list.menu.connected', path: '/chain-chat' },
  { name: 'settings.world', path: '/world' },
];

export const isAt = ({ path, others = [] }: Page, pathname: string): boolean =>
  [path, ...others].some(address => pathname === address || pathname.startsWith(`${address}/`));

/** Start has no name of its own. */
export const nameOfPage = (pathname: string): TranslationKey | undefined =>
  [...places, ...morePlaces, ...otherPages]
    .flatMap((page: Place | Page) => [page, ...('within' in page ? page.within ?? [] : [])])
    .find(page => isAt(page, pathname))?.name;
