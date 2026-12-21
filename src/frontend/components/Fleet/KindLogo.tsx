'use client';

import React from 'react';
import { Box } from '@mui/material';
import type { FleetMachineKind } from '@/shared/types/fleet';
import { mixColor } from './mapRender';
import { KIND_GLYPHS, THIS_GLYPH, machineColor } from './visuals';

export interface KindLogoProps {
  kind: FleetMachineKind;
  /** This FLUJO: the bright star of the map instead of the kind's glyph. */
  isThis?: boolean;
  size?: number;
  dimmed?: boolean;
}

/** The mark of a place a machine runs (a computer, Docker, Modal, RunPod, Fly), as a small glowing tile. */
export default function KindLogo({ kind, isThis = false, size = 36, dimmed = false }: KindLogoProps) {
  const color = isThis ? '#8b7cff' : machineColor(kind);
  const end = isThis ? '#31d2ed' : mixColor(color, '#0b1020', 0.35);
  return (
    <Box
      aria-hidden="true"
      sx={{
        display: 'grid',
        placeItems: 'center',
        width: size,
        height: size,
        flexShrink: 0,
        borderRadius: `${Math.round(size * 0.3)}px`,
        background: `linear-gradient(145deg, ${mixColor(color, '#ffffff', 0.3)}, ${color} 45%, ${end})`,
        boxShadow: dimmed ? 'none' : `0 6px 18px ${color}55, inset 0 1px 0 rgba(255,255,255,0.35)`,
        opacity: dimmed ? 0.55 : 1,
        filter: dimmed ? 'saturate(0.4)' : 'none',
      }}
    >
      <svg width={size * 0.62} height={size * 0.62} viewBox="0 0 24 24" focusable="false">
        <path d={isThis ? THIS_GLYPH : KIND_GLYPHS[kind]} fill={isThis ? '#ffffff' : 'rgba(8, 11, 26, 0.82)'} fillRule="evenodd" />
      </svg>
    </Box>
  );
}
