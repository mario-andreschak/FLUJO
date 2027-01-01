'use client';

import { Box } from '@mui/material';
import { alpha, useTheme } from '@mui/material/styles';
import type { SvgIconComponent } from '@mui/icons-material';
import AccessTimeRounded from '@mui/icons-material/AccessTimeRounded';
import AutoAwesomeOutlined from '@mui/icons-material/AutoAwesomeOutlined';
import BoltRounded from '@mui/icons-material/BoltRounded';
import ExtensionOutlined from '@mui/icons-material/ExtensionOutlined';
import FlagOutlined from '@mui/icons-material/FlagOutlined';
import FormatListNumberedRounded from '@mui/icons-material/FormatListNumberedRounded';
import InsertDriveFileOutlined from '@mui/icons-material/InsertDriveFileOutlined';
import LoginRounded from '@mui/icons-material/LoginRounded';
import PersonOutlineRounded from '@mui/icons-material/PersonOutlineRounded';
import SmartToyOutlined from '@mui/icons-material/SmartToyOutlined';
import { stepColors } from '@/frontend/utils/stepColors';
import type { NodeType } from '@/shared/types/flow';

const STEP_ICONS: Record<NodeType, SvgIconComponent> = {
  start: LoginRounded,
  process: AutoAwesomeOutlined,
  human: PersonOutlineRounded,
  subflow: SmartToyOutlined,
  static: FormatListNumberedRounded,
  signal: BoltRounded,
  finish: FlagOutlined,
  mcp: ExtensionOutlined,
  resource: InsertDriveFileOutlined,
  trigger: AccessTimeRounded,
};

export const useStepColors = (): Record<NodeType, string> => stepColors[useTheme().palette.mode];

export const isStepKind = (type: string | undefined): type is NodeType => type !== undefined && type in STEP_ICONS;

/** The sign of a kind of step, the same on the map, in the list, in menus and above its settings. */
export function StepIcon({ type, size = 32 }: { type: string; size?: number }) {
  const colors = useStepColors();
  const kind = isStepKind(type) ? type : 'process';
  const Icon = STEP_ICONS[kind];
  return (
    <Box aria-hidden data-step-icon={kind} sx={{ width: size, height: size, flexShrink: 0, display: 'grid', placeItems: 'center', borderRadius: 1, color: colors[kind], bgcolor: alpha(colors[kind], 0.14) }}>
      <Icon sx={{ width: size * 0.6, height: size * 0.6 }} />
    </Box>
  );
}
