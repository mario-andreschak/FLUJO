"use client";

import { Box, Card, CardActionArea, IconButton, Skeleton, Tooltip, Typography } from '@mui/material';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { CutText } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Flow } from '@/frontend/types/flow/flow';

interface FlowCardProps {
  flow: Flow;
  selected: boolean;
  /** Missing where the window around the card is what a person chooses. */
  onSelect?: (flowId: string) => void;
  onToggleFavorite?: (flowId: string) => void;
}

const modelsOf = ({ nodes }: Flow) => nodes.flatMap(({ data }) => (typeof data?.properties?.boundModel === 'string' ? [data.properties.boundModel] : []));

/** One agent in the windows where an agent is picked. */
export default function FlowCard({ flow, selected, onSelect, onToggleFavorite }: FlowCardProps) {
  const { t } = useI18n();
  const starLabel = t(flow.favorite ? 'flows.card.favoriteRemove' : 'flows.card.favoriteAdd');
  const about = (
    <>
      <Typography component="div" title={flow.name} sx={{ fontWeight: 570, overflowWrap: 'anywhere' }}>{flow.name}</Typography>
      {flow.apiName && <Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{t('common.programName', { name: flow.apiName })}</Typography>}
      {flow.description && <CutText lines={3} component="div" variant="body2" color="textSecondary">{flow.description}</CutText>}
    </>
  );
  return (
    <Card variant="outlined" data-tutorial-flow-id={flow.id} sx={{ position: 'relative', height: '100%', display: 'flex', flexDirection: 'column', ...(selected && { borderColor: 'primary.main', bgcolor: 'action.selected' }) }}>
      {onSelect
        ? <CardActionArea onClick={() => onSelect(flow.id)} sx={{ flex: 1, minWidth: 0, p: 1.5, pr: onToggleFavorite ? 6 : 1.5 }}>{about}</CardActionArea>
        : <Box sx={{ flex: 1, minWidth: 0, p: 1.5 }}>{about}</Box>}
      {onToggleFavorite && (
        <Tooltip title={starLabel}>
          <IconButton size="small" aria-label={starLabel} aria-pressed={flow.favorite === true} onClick={() => onToggleFavorite(flow.id)} sx={{ position: 'absolute', top: 6, right: 6, color: flow.favorite ? 'warning.main' : 'text.secondary' }}>
            {flow.favorite ? <StarIcon fontSize="small" /> : <StarBorderIcon fontSize="small" />}
          </IconButton>
        </Tooltip>
      )}
      <AllowanceBar entity={{ kind: 'flows', id: flow.id }} modelIds={modelsOf(flow)} />
    </Card>
  );
}

export const FlowCardSkeleton = () => (
  <Card variant="outlined" sx={{ height: '100%', p: 1.5 }}>
    <Box sx={{ display: 'grid', gap: 0.5 }}>
      <Skeleton variant="text" width="55%" />
      <Skeleton variant="text" />
      <Skeleton variant="text" width="85%" />
    </Box>
  </Card>
);
