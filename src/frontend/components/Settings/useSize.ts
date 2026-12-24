import { useI18n } from '@/frontend/contexts/I18nContext';

const UNITS = ['kilobyte', 'megabyte', 'gigabyte', 'terabyte'];

/** Writes a number of bytes the way people read it. */
export function useSize(): (bytes: number) => string {
  const { formatNumber } = useI18n();
  return (bytes) => {
    const kilobytes = Math.ceil(bytes / 1000);
    const power = kilobytes < 1000 ? 0 : Math.min(UNITS.length - 1, Math.floor(Math.log10(kilobytes) / 3));
    return formatNumber(kilobytes / 1000 ** power, { style: 'unit', unit: UNITS[power], maximumFractionDigits: power > 1 ? 1 : 0 });
  };
}
