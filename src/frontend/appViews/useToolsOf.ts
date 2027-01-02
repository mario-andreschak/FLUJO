'use client';

import { useReading, type Reading } from '@/frontend/hooks/useReading';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { offeredBy, toolsOf } from './asking';
import { appOf } from './sides';
import type { AppView } from './views';

/** The tools a person can feed a view with. Without one nothing is asked for. */
export const useToolsOf = (view: Pick<AppView, 'serverName' | 'uri'> | undefined): Reading<MCPToolResponse[]> =>
  useReading(view ? `tools of ${appOf(view)}` : null, async () => offeredBy(view!, await toolsOf(view!)), ['servers']);
