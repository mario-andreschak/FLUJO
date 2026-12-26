import { request } from '@/frontend/utils/request';

type SharedValueChange =
  | { action: 'setAll'; variables: Record<string, unknown>; remove?: string[]; renames?: Record<string, string> }
  | { action: 'delete'; key: string };

/** Saves values that apps, AIs and agents share. */
export const changeSharedValues = (change: SharedValueChange): Promise<void> => request('/api/env', 'POST', change);
