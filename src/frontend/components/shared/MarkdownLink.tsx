'use client';

import React from 'react';
import { Typography } from '@mui/material';
import type { Components } from 'react-markdown';

/**
 * Shared link rendering for every react-markdown surface (chats, tool results, Ask FLUJO, ...).
 *
 * The color is a CSS custom property: the surface decides which link
 * color it can carry, the link itself just consumes it and always underlines.
 * The `inherit` fallback means the worst case equals the surrounding body text
 * color, which is guaranteed readable on every surface.
 */
const LINK_COLOR_VAR = '--flujo-link-color';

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
