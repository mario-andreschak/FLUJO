"use client";

import { useEffect, useState } from 'react';
import { personaSettingsService } from '@/frontend/services/personas/settings';
import type { PersonaSettingsOptions } from '@/shared/types/enduringAgent';

/** What can be chosen. Null until it is there; what is stored is shown either way. */
export function useSettingsOptions(): PersonaSettingsOptions | null {
  const [options, setOptions] = useState<PersonaSettingsOptions | null>(null);
  useEffect(() => {
    let current = true;
    personaSettingsService.options().then((next) => { if (current) setOptions(next); }, () => undefined);
    return () => { current = false; };
  }, []);
  return options;
}
