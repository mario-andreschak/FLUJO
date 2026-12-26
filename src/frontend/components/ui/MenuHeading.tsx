import type { ReactNode } from 'react';
import { ListSubheader } from '@mui/material';

/** Names the entries below it in a menu or a list to choose from. Material UI makes an entry of everything it finds in a list, so nothing it hands over is used. */
export default function MenuHeading({ children }: { children: ReactNode }) {
  return <ListSubheader role="presentation">{children}</ListSubheader>;
}
