"use client";

import React, { useEffect, useRef } from 'react';
import {
  Box,
  CircularProgress,
  IconButton,
  InputAdornment,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import CloseIcon from '@mui/icons-material/Close';
import KeyboardArrowUpIcon from '@mui/icons-material/KeyboardArrowUp';
import KeyboardArrowDownIcon from '@mui/icons-material/KeyboardArrowDown';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useLater } from '@/frontend/hooks/timing';

export interface ChatTranscriptSearchProps {
  open: boolean;
  focusRequestKey?: number;
  query: string;
  onQueryChange: (query: string) => void;
  matchCount: number;
  activeMatchOrdinal: number;
  isLoadingHistory: boolean;
  onNext: () => void;
  onPrevious: () => void;
  onClose: () => void;
}

const ChatTranscriptSearch: React.FC<ChatTranscriptSearchProps> = ({
  open,
  focusRequestKey = 0,
  query,
  onQueryChange,
  matchCount,
  activeMatchOrdinal,
  isLoadingHistory,
  onNext,
  onPrevious,
  onClose,
}) => {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusLater = useLater();

  useEffect(() => {
    if (!open) return undefined;
    focusLater(() => {
      const input = inputRef.current;
      if (input) {
        input.focus();
        input.select?.();
      }
    }, 'frame');
    return focusLater.cancel;
  }, [open, focusRequestKey, focusLater]);

  if (!open) return null;

  const hasQuery = query.trim().length > 0;
  const statusText = !hasQuery
    ? ''
    : matchCount > 0
      ? t('chat.search.matchPosition', { current: activeMatchOrdinal, total: matchCount })
      : isLoadingHistory
        ? t('chat.search.searching')
        : t('chat.search.noMatches');

  return (
    <Box
      role="search"
      aria-label={t('chat.search.region')}
      data-testid="chat-transcript-search"
      sx={{
        px: { xs: 1, sm: 1.5 },
        py: 0.5,
        display: 'flex',
        alignItems: 'center',
        gap: 0.75,
        borderBottom: 1,
        borderColor: 'divider',
        bgcolor: 'background.paper',
      }}
    >
      <TextField
        inputRef={inputRef}
        size="small"
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        placeholder={t('chat.search.placeholder')}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          } else if (event.key === 'Enter') {
            event.preventDefault();
            if (event.shiftKey) onPrevious();
            else onNext();
          }
        }}
        sx={{
          flex: '1 1 220px',
          maxWidth: 460,
          '& .MuiOutlinedInput-root': { minHeight: 30, fontSize: '0.82rem' },
          '& .MuiOutlinedInput-input': { py: 0.5 },
        }}
        slotProps={{
          htmlInput: { 'aria-label': t('chat.search.inputLabel') },
          input: {
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" />
              </InputAdornment>
            ),
            endAdornment: isLoadingHistory ? (
              <InputAdornment position="end">
                <CircularProgress size={14} thickness={5} aria-label={t('chat.search.searching')} />
              </InputAdornment>
            ) : undefined,
          },
        }}
      />

      {hasQuery && (
        <Typography
          role="status"
          aria-live="polite"
          variant="caption"
          color="text.secondary"
          data-testid="chat-transcript-search-count"
          sx={{ minWidth: 64, textAlign: 'center', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}
        >
          {statusText}
        </Typography>
      )}

      <Tooltip title={t('chat.search.previous')} disableInteractive>
        <span>
          <IconButton
            size="small"
            onClick={onPrevious}
            disabled={matchCount === 0}
            aria-label={t('chat.search.previous')}
          >
            <KeyboardArrowUpIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('chat.search.next')} disableInteractive>
        <span>
          <IconButton
            size="small"
            onClick={onNext}
            disabled={matchCount === 0}
            aria-label={t('chat.search.next')}
          >
            <KeyboardArrowDownIcon fontSize="small" />
          </IconButton>
        </span>
      </Tooltip>

      <Tooltip title={t('chat.search.close')} disableInteractive>
        <IconButton size="small" onClick={onClose} aria-label={t('chat.search.close')}>
          <CloseIcon fontSize="small" />
        </IconButton>
      </Tooltip>
    </Box>
  );
};

export default ChatTranscriptSearch;
