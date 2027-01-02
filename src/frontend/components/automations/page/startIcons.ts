import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded';
import AccountTreeOutlined from '@mui/icons-material/AccountTreeOutlined';
import FolderOutlined from '@mui/icons-material/FolderOutlined';
import LanguageRounded from '@mui/icons-material/LanguageRounded';
import LinkRounded from '@mui/icons-material/LinkRounded';
import WidgetsOutlined from '@mui/icons-material/WidgetsOutlined';
import type { TriggerType } from '@/shared/types/plannedExecution';

export const START_ICONS: Record<TriggerType, typeof AccessTimeRounded> = {
  schedule: AccessTimeRounded,
  webhook: LinkRounded,
  'file-watch': FolderOutlined,
  'mcp-poll': WidgetsOutlined,
  'mcp-event': WidgetsOutlined,
  'url-watch': LanguageRounded,
  'flow-event': AccountTreeOutlined,
};
