'use client';

import React from 'react';
import { Typography } from '@mui/material';
import type { Theme } from '@mui/material/styles';
import type { Components } from 'react-markdown';

/**
 * Shared link rendering for every react-markdown surface (chat bubbles, tool
 * results, Ask FLUJO, ...).
 *
 * The color is a CSS custom property: the surface decides which link
 * color it can carry, the link itself just consumes it and always underlines.
 * The `inherit` fallback means the worst case equals the surrounding body text
 * color, which is guaranteed readable on every surface.
 */
export const LINK_COLOR_VAR = '--flujo-link-color';

/**
 * Accessible link color for a neutral surface (background/paper): the darker
 * primary shade in light mode, the lighter one in dark mode. Both sit far away
 * from the surface luminance, unlike `primary.main`.
 */
export function surfaceLinkColor(theme: Theme): string {
  return theme.palette.mode === 'dark' ? theme.palette.primary.light : theme.palette.primary.dark;
}

/** Link color declaration for a container; every chat bubble is pale enough for the surface color. */
export function markdownLinkVars(theme: Theme): Record<string, string> {
  return { [LINK_COLOR_VAR]: surfaceLinkColor(theme) };
}

/** The `a` renderer: inherits the surface's link color and always underlines. */
export const MarkdownLink: NonNullable<Components['a']> = ({ href, children, ...rest }) => (
  <Typography
    component="a"
    href={href}
    title={rest.title}
    sx={{
      color: `var(${LINK_COLOR_VAR}, inherit)`,
      fontWeight: 500,
      textDecoration: 'underline',
      textDecorationThickness: '1px',
      textUnderlineOffset: '2px',
      // Keep long URLs from blowing out narrow bubbles.
      overflowWrap: 'anywhere',
      '&:hover': { textDecorationThickness: '2px' },
      '&:focus-visible': { outline: '2px solid currentColor', outlineOffset: '2px', borderRadius: '2px' },
    }}
  >
    {children}
  </Typography>
);

/** Drop-in `components` for markdown that only needs the link fix. */
export const MARKDOWN_LINK_COMPONENTS: Components = { a: MarkdownLink };
