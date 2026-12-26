import type { ReactNode } from 'react';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import QuietButton from './QuietButton';

/** Above the head of a page that belongs to another one: the way there. */
export default function WayUp({ href, children }: { href: string; children: ReactNode }) {
  return <QuietButton size="small" startIcon={<ArrowBackRounded />} href={href} sx={{ ml: -1.25, mb: 0.5 }}>{children}</QuietButton>;
}
