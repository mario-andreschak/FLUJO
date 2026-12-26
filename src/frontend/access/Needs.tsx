"use client";

import type { ReactNode } from 'react';
import { Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { TranslationKey } from '@/frontend/i18n';
import type { WorkspaceRight } from '@/shared/types/accounts';
import LookOnly from './LookOnly';
import { useMay } from './rights';

type Needed = Extract<WorkspaceRight, 'admin' | 'host' | 'installation'>;

const MAY_SEE: Readonly<Record<Needed, TranslationKey>> = {
  admin: 'problem.WORKSPACE_ADMIN_REQUIRED', host: 'problem.HOST_ACCESS_REQUIRED', installation: 'problem.ADMIN_REQUIRED',
};
const MAY_CHANGE: Readonly<Record<Needed, TranslationKey>> = {
  admin: 'people.change.admin', host: 'people.change.host', installation: 'people.change.installation',
};

/** Whoever lacks this right reads who has it, in place of what would only be refused; with `isShown` it stays there, switched off. */
export default function Needs({ right, isShown = false, children }: { right: Needed; isShown?: boolean; children: ReactNode }) {
  const { t } = useI18n();
  const may = useMay(right);
  if (may) return children;
  const who = <Typography color="textSecondary" sx={{ pb: isShown ? 1.5 : 0 }}>{t((isShown ? MAY_CHANGE : MAY_SEE)[right])}</Typography>;
  return isShown ? <><LookOnly right={right}>{children}</LookOnly>{who}</> : who;
}
