'use client';

import { ListSubheader, Menu, MenuItem, Typography } from '@mui/material';
import { useOffered, type MoreMenuItem } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { NodeType } from '@/shared/types/flow';

export interface MapPoint { x: number; y: number }

export type FollowingKind = Exclude<NodeType, 'start' | 'trigger'>;

/** A menu at a place of the map: the actions of what is there, or the kinds of step that can follow. */
export default function MapMenu({ at, label, isQuestion = false, items: all, onClose }: { at: MapPoint | undefined; label: string; isQuestion?: boolean; items: readonly MoreMenuItem[]; onClose: () => void }) {
  const items = useOffered(all);
  return (
    <Menu open={at !== undefined && items.length > 0} onClose={onClose} anchorReference="anchorPosition" anchorPosition={at && { left: at.x, top: at.y }} slotProps={{ list: { 'aria-label': label }, paper: { sx: { maxWidth: 'min(360px, calc(100vw - 32px))' } } }}>
      {isQuestion && <ListSubheader role="presentation" sx={{ bgcolor: 'transparent', lineHeight: 1.5, py: 1 }}>{label}</ListSubheader>}
      {items.map(item => (
        <MenuItem key={item.key} onClick={() => { onClose(); item.onSelect?.(); }} sx={{ whiteSpace: 'normal' }}>{item.label}</MenuItem>
      ))}
    </Menu>
  );
}

export function KindLabel({ type }: { type: FollowingKind }) {
  const { t } = useI18n();
  return (
    <span>
      <Typography component="span" sx={{ display: 'block' }}>{t(`agentEdit.kind.${type}`)}</Typography>
      <Typography component="span" variant="body2" color="textSecondary" sx={{ display: 'block' }}>{t(`agentEdit.kind.${type}.about`)}</Typography>
    </span>
  );
}
