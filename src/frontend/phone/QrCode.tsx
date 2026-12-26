"use client";

import { useMemo } from 'react';
import { Box } from '@mui/material';
import { encode } from 'uqr';

/** The free edge a camera needs around the code. */
const EDGE = 3;

/** An address for the camera of a phone. It is black on white in every theme, or cameras do not read it. */
export default function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const { data, size: width } = encode(text, { border: EDGE });
    return { size: width, path: data.flatMap((row, y) => row.flatMap((isDark, x) => isDark ? [`M${x} ${y}h1v1h-1z`] : [])).join('') };
  }, [text]);
  return (
    <Box component="svg" role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges"
      sx={{ display: 'block', width: 'min(240px, 100%)', borderRadius: 2, border: 1, borderColor: 'divider' }}>
      <path fill="#fff" d={`M0 0h${size}v${size}H0z`} />
      <path fill="#000" d={path} />
    </Box>
  );
}
