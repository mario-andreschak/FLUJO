'use client';

import { Box } from '@mui/material';
import CloudOutlined from '@mui/icons-material/CloudOutlined';
import ComputerRounded from '@mui/icons-material/ComputerRounded';
import DnsOutlined from '@mui/icons-material/DnsOutlined';
import ExtensionOutlined from '@mui/icons-material/ExtensionOutlined';
import GroupsOutlined from '@mui/icons-material/GroupsOutlined';
import type { FleetMachineKind } from '@/shared/types/fleet';

export const MACHINE_ICONS = {
  desktop: ComputerRounded,
  server: DnsOutlined,
  docker: DnsOutlined,
  modal: CloudOutlined,
  runpod: CloudOutlined,
  fly: CloudOutlined,
  team: GroupsOutlined,
  outside: ExtensionOutlined,
} satisfies Record<FleetMachineKind | 'team' | 'outside', typeof ComputerRounded>;

export default function MachineIcon({ of }: { of: keyof typeof MACHINE_ICONS }) {
  const Icon = MACHINE_ICONS[of];
  return (
    <Box aria-hidden="true" sx={{ width: 36, height: 36, flexShrink: 0, display: 'grid', placeItems: 'center', borderRadius: 1, bgcolor: 'action.hover', color: 'text.secondary' }}>
      <Icon fontSize="small" />
    </Box>
  );
}
