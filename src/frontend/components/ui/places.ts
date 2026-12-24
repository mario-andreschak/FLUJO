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

export interface Place {
  name: TranslationKey;
  path: string;
  /** Addresses whose content belongs to this place. */
  others?: string[];
  icon: ElementType;
  /** What the tour points at. */
  tour: string;
}

export const places: Place[] = [
  { name: 'frame.agents', path: '/flows', others: ['/personas', '/roles', '/harness', '/packages'], icon: PersonOutlineRounded, tour: 'nav-flows' },
  { name: 'frame.automations', path: '/automation/triggers', others: ['/automation', '/executions', '/waves'], icon: AccessTimeRounded, tour: 'nav-executions' },
  { name: 'frame.apps', path: '/mcp', icon: DashboardCustomizeOutlined, tour: 'nav-mcp' },
  { name: 'frame.models', path: '/models', icon: AutoAwesomeOutlined, tour: 'nav-models' },
  { name: 'frame.machines', path: '/fleet', icon: MonitorRounded, tour: 'nav-fleet' },
];

export const morePlaces: Place[] = [
  { name: 'frame.usage', path: '/statistics', icon: InsertChartOutlinedRounded, tour: 'nav-statistics' },
  { name: 'frame.settings', path: '/settings', icon: SettingsOutlined, tour: 'nav-settings' },
  { name: 'frame.help', path: '/docs', icon: HelpOutlineRounded, tour: 'nav-docs' },
];

const otherPages: Array<Pick<Place, 'name' | 'path'>> = [
  { name: 'chat.list.new', path: '/chat' },
  { name: 'meetings.title', path: '/meetings' },
  { name: 'chainChat.title', path: '/chain-chat' },
  { name: 'settings.world', path: '/world' },
];

export const isAt = ({ path, others = [] }: Pick<Place, 'path' | 'others'>, pathname: string): boolean =>
  [path, ...others].some(address => pathname === address || pathname.startsWith(`${address}/`));

/** Start has no name of its own. */
export const nameOfPage = (pathname: string): TranslationKey | undefined =>
  [...places, ...morePlaces, ...otherPages].find(place => isAt(place, pathname))?.name;
