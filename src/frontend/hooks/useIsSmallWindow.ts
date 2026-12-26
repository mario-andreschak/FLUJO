import { useMediaQuery } from '@mui/material';

/** A phone, upright or turned: too narrow or too low to show two things at once. */
export const useIsSmallWindow = (): boolean => useMediaQuery('(max-width: 599.95px), (max-height: 599.95px)');
