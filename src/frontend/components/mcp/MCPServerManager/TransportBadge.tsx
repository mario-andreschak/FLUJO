'use client';

import { Box, Tooltip } from '@mui/material';
import TerminalIcon from '@mui/icons-material/Terminal';
import WifiIcon from '@mui/icons-material/Wifi';
import StreamIcon from '@mui/icons-material/Stream';
import HttpIcon from '@mui/icons-material/Http';
import { useThemeUtils } from '@/frontend/utils/theme';
import { useI18n } from '@/frontend/contexts/I18nContext';

const ICONS = { stdio: TerminalIcon, websocket: WifiIcon, sse: StreamIcon, streamable: HttpIcon };

/** How FLUJO reaches an app, as an icon. The card around it is the click target, so it is no button. */
export default function TransportBadge({ transport }: { transport: keyof typeof ICONS }) {
  const { t } = useI18n();
  const { fg, bg } = useThemeUtils().colors.domain.transport[transport];
  const label = t(`mcp.server.transport.${transport}`);
  const Icon = ICONS[transport];
  return (
    <Tooltip title={label} arrow placement="top" disableInteractive>
      <Box
        component="span"
        role="img"
        tabIndex={0}
        aria-label={label}
        data-testid="transport-badge-compact"
        sx={{
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
          width: 26, height: 26, borderRadius: '50%', bgcolor: bg, color: fg, lineHeight: 0, outlineOffset: 2,
          '& svg': { fontSize: 17, color: 'inherit' },
        }}
      >
        <Icon />
      </Box>
    </Tooltip>
  );
}
