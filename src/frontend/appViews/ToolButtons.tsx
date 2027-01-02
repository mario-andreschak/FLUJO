'use client';

import { MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { nameOfTool } from './asking';

/** So many stand side by side. More of them are in a menu. */
const SIDE_BY_SIDE = 3;

/** What a view can show: a button for each tool that feeds it. */
export function ToolButtons({ view, tools, onChoose }: {
  view: string;
  tools: readonly MCPToolResponse[];
  onChoose: (tool: MCPToolResponse) => void;
}) {
  const { t } = useI18n();
  const shows = t('views.choose.shows');
  if (tools.length > SIDE_BY_SIDE) {
    return <MoreMenu label={`${shows}: ${view}`} text={shows} items={tools.map(tool => ({ key: `tool ${tool.name}`, label: nameOfTool(tool), onSelect: () => onChoose(tool) }))} />;
  }
  return tools.map(tool => <QuietButton key={tool.name} size="small" onClick={() => onChoose(tool)}>{nameOfTool(tool)}</QuietButton>);
}
