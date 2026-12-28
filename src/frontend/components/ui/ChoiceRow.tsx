'use client';

import type { ReactNode } from 'react';
import ChevronRightRounded from '@mui/icons-material/ChevronRightRounded';
import ItemRow from './ItemRow';

export interface ChoiceRowProps {
  icon: ReactNode;
  name: ReactNode;
  about: ReactNode;
  disabled?: boolean;
  href?: string;
  onChoose?: () => void;
}

export default function ChoiceRow({ icon, name, about, disabled, href, onChoose }: ChoiceRowProps) {
  return (
    <ItemRow
      roomy
      leading={icon}
      primary={name}
      secondary={about}
      trailing={<span data-choice-arrow><ChevronRightRounded fontSize="small" /></span>}
      href={disabled ? undefined : href}
      onSelect={disabled ? undefined : onChoose}
    />
  );
}
