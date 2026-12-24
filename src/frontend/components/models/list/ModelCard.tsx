"use client";

import {
  Card,
  CardActionArea,
  CardContent,
  Checkbox,
  Radio,
  Typography,
  Box,
  Chip,
  Tooltip,
  alpha,
  useTheme,
} from '@mui/material';
import { providerMark, providerGroupOf, PROVIDER_GROUP_COLORS } from '@/shared/types/model/providerGroups';
import MemoryOutlinedIcon from '@mui/icons-material/MemoryOutlined';
import { Model } from '@/shared/types';
import { getProviderProfile } from '@/shared/types/model/provider';
import { modelProviderLabel } from '../providerLabel';
import { runsElsewhere } from '@/shared/a2aModels';
import AllowanceBar from '@/frontend/components/shared/AllowanceBar';
import { useI18n } from '@/frontend/contexts/I18nContext';

export interface ModelCardProps {
  model: Model;
  selected?: boolean;
  onSelect?: (modelId: string) => void;
  /** Visual and accessibility semantics for one- or many-model selection. */
  selectionMode?: 'single' | 'multiple';
  /** Disabled models stay visible without accepting selection. */
  disabled?: boolean;
}

/** One AI in a picker: the whole card is one selection target. */
export const ModelCard = ({ model, selected = false, onSelect, selectionMode = 'single', disabled = false }: ModelCardProps) => {
  const { t, formatNumber } = useI18n();
  const theme = useTheme();
  const providerProfile = getProviderProfile(model.provider, model.adapter);
  const providerLabel = modelProviderLabel(model, t);
  const shownAddress = runsElsewhere(model) ? undefined : model.baseUrl;
  const providerInitials = providerMark(model.fallbackPolicy ? 'Fallback Policy' : providerLabel);
  const providerColor = model.fallbackPolicy ? theme.palette.primary.main : PROVIDER_GROUP_COLORS[providerGroupOf(providerProfile.id)];

  const body = (
    <CardContent sx={{ flexGrow: 1, p: 2, pb: 1.5, '&:last-child': { pb: 1.5 } }}>
      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1.35,
          minWidth: 0,
          mb: 1.35,
        }}
      >
        <Box
          aria-hidden="true"
          sx={{
            width: 48,
            height: 48,
            flexShrink: 0,
            display: 'grid',
            placeItems: 'center',
            borderRadius: 3,
            // The same vendor accent as the provider picker (#1278).
            color: providerColor,
            bgcolor: alpha(providerColor, 0.14),
            border: `1px solid ${alpha(providerColor, 0.24)}`,
          }}
        >
          <Typography variant="subtitle2" sx={{ fontWeight: 800, letterSpacing: '-0.02em' }}>
            {providerInitials}
          </Typography>
        </Box>

        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography variant="h6" component="h3" noWrap title={model.displayName || model.name}>
            {model.displayName || model.name}
          </Typography>
          {model.displayName && (
            <Typography variant="caption" color="text.secondary" component="div" noWrap title={model.name}>
              {model.name}
            </Typography>
          )}
          {model.apiName && (
            <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: 'anywhere' }}>
              {t('common.programName', { name: model.apiName })}
            </Typography>
          )}
          <Chip
            label={model.fallbackPolicy ? `${t('models.policy.badge')} · ${model.fallbackPolicy.modelIds.length}` : providerLabel}
            size="small"
            sx={{
              mt: 0.45,
              height: 21,
              color: 'primary.main',
              bgcolor: alpha(theme.palette.primary.main, 0.08),
              border: `1px solid ${alpha(theme.palette.primary.main, 0.13)}`,
              '& .MuiChip-label': { px: 0.85, fontSize: '0.68rem', fontWeight: 700 },
            }}
          />
        </Box>
      </Box>

      {model.description && (
        <Typography
          variant="body2"
          color="text.secondary"
          sx={{
            mb: 1.35,
            minHeight: 38,
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          {model.description}
        </Typography>
      )}

      {(typeof model.contextWindow === 'number' || shownAddress) && (
        <Box
          sx={{
            mt: 'auto',
            display: 'grid',
            overflow: 'hidden',
            borderRadius: 3,
            border: `1px solid ${alpha(theme.palette.primary.main, 0.12)}`,
            bgcolor: alpha(theme.palette.background.default, theme.palette.mode === 'dark' ? 0.38 : 0.34),
          }}
        >
          {typeof model.contextWindow === 'number' && (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.8, minWidth: 0, px: 1.15, py: 0.8 }}>
              <Box
                sx={{
                  width: 28,
                  height: 28,
                  flexShrink: 0,
                  display: 'grid',
                  placeItems: 'center',
                  borderRadius: 2,
                  color: 'primary.main',
                  bgcolor: alpha(theme.palette.primary.main, 0.1),
                }}
              >
                <MemoryOutlinedIcon sx={{ fontSize: 17 }} />
              </Box>
              <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0, color: 'text.secondary' }}>
                <Box component="span" sx={{ color: 'text.primary', fontWeight: 650 }}>
                  {t('models.card.context')}
                </Box>
                {' · '}{formatNumber(model.contextWindow)} {t('models.card.tokens')}
              </Typography>
            </Box>
          )}

          {shownAddress && (
            <Tooltip title={shownAddress} arrow placement="top">
              <Typography
                variant="caption"
                noWrap
                sx={{
                  minWidth: 0,
                  px: 1.2,
                  py: 0.7,
                  color: 'text.secondary',
                  borderTop: typeof model.contextWindow === 'number'
                    ? `1px solid ${alpha(theme.palette.divider, 0.75)}`
                    : undefined,
                  bgcolor: alpha(theme.palette.background.paper, 0.3),
                }}
              >
                {shownAddress}
              </Typography>
            </Tooltip>
          )}
        </Box>
      )}

    </CardContent>
  );

  return (
    <Card
      elevation={0}
      role={selectionMode === 'multiple' ? 'checkbox' : 'radio'}
      aria-checked={selected}
      aria-disabled={disabled || undefined}
      sx={{
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
        overflow: 'hidden',
        borderColor: selected ? 'primary.main' : 'divider',
        bgcolor: selected ? 'action.selected' : 'background.paper',
        opacity: disabled ? 0.58 : 1,
        '&:hover': { borderColor: 'action.active' },
      }}
    >
      <Box sx={{ position: 'absolute', top: 6, left: 6, zIndex: 2, pointerEvents: 'none' }}>
        {selectionMode === 'multiple'
          ? <Checkbox checked={selected} disabled={disabled} tabIndex={-1} />
          : <Radio checked={selected} disabled={disabled} tabIndex={-1} />}
      </Box>
      <CardActionArea
        disabled={disabled}
        onClick={() => !disabled && onSelect?.(model.id)}
        sx={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'stretch' }}
      >
        {body}
      </CardActionArea>
      <AllowanceBar modelIds={model.fallbackPolicy?.modelIds ?? [model.id]} />
    </Card>
  );
};

export default ModelCard;
