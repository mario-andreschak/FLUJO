'use client';

import { MoreMenu, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { MCPToolResponse } from '@/shared/types/mcp';
import { nameOfTool } from './asking';

/** What a view can show: a button for each tool that feeds it. */
export function ToolButtons({ view, tools, most = 3, onChoose }: {
  view: string;
  tools: readonly MCPToolResponse[];
  /** So many stand side by side. More of them are in a menu. */
  most?: number;
  onChoose: (tool: MCPToolResponse) => void;
}) {
  const { t } = useI18n();
  const shows = t('views.choose.shows');
  if (tools.length > most) {
    return <MoreMenu label={`${shows}: ${view}`} text={shows} items={tools.map(tool => ({ key: `tool ${tool.name}`, label: nameOfTool(tool), onSelect: () => onChoose(tool) }))} />;
  }
  return tools.map(tool => <QuietButton key={tool.name} size="small" onClick={() => onChoose(tool)}>{nameOfTool(tool)}</QuietButton>);
}
