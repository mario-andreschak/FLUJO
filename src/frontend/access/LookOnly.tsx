"use client";

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Alert } from '@mui/material';
import { ThemeProvider, useTheme } from '@mui/material/styles';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import type { WorkspaceRight } from '@/shared/types/accounts';
import { accessWatch } from './accessWatch';
import CopyTypedText from './CopyTypedText';
import { useMay } from './rights';

const CHANGES_SOMETHING = ['MuiTextField', 'MuiSelect', 'MuiSwitch', 'MuiCheckbox', 'MuiRadio', 'MuiAutocomplete', 'MuiSlider'] as const;

const CHECK_MS = 10_000;

const IsOff = createContext(false);

/** Whether fields, switches and main buttons are off here, because the person may only look. */
export const useIsLookOnly = () => useContext(IsOff);

function Fields({ off, children }: { off: boolean; children: ReactNode }) {
  const outer = useTheme();
  const theme = useMemo(() => ({
    ...outer,
    components: {
      ...outer.components,
      ...Object.fromEntries(CHANGES_SOMETHING.map((name) => {
        const own = outer.components?.[name];
        return [name, { ...own, defaultProps: { ...own?.defaultProps, disabled: off || undefined } }];
      })),
    },
  }), [outer, off]);
  return <IsOff.Provider value={off}><ThemeProvider theme={theme}>{children}</ThemeProvider></IsOff.Provider>;
}

/** Everything in here can be read by everybody. Fields and switches work for people who may change this workspace, or have the right named. */
export default function LookOnly({ right = 'edit', children }: { right?: WorkspaceRight; children: ReactNode }) {
  return <Fields off={!useMay(right)}>{children}</Fields>;
}

/** What only looks at something, such as a search, or belongs to the person alone. It works for everybody. */
export function ForOneself({ children }: { children: ReactNode }) {
  return <Fields off={false}>{children}</Fields>;
}

export function LookOnlyNotice() {
  const { t } = useI18n();
  const mayChange = useMay('edit');
  useInterval(() => { void accessWatch.check(); }, mayChange ? null : CHECK_MS);
  return mayChange ? null : (
    <Alert severity="info" sx={{ borderRadius: 0 }}>
      {t('people.lookOnly')}
      <CopyTypedText />
    </Alert>
  );
}
