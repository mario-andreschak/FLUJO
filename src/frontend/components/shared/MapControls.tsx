import { Box } from '@mui/material';
import { Controls, type ControlProps } from '@xyflow/react';
import { useI18n } from '@/frontend/contexts/I18nContext';

/** What a screen reader says for the parts of a map: its `ariaLabelConfig`. */
export function useMapWords() {
  const { t } = useI18n();
  return {
    'controls.ariaLabel': t('fleet.map.controls'),
    'controls.zoomIn.ariaLabel': t('fleet.map.zoomIn'),
    'controls.zoomOut.ariaLabel': t('fleet.map.zoomOut'),
    'controls.fitView.ariaLabel': t('fleet.map.fit'),
    'minimap.ariaLabel': t('fleet.map.small'),
  };
}

/** The buttons of a map in a line of their own below it, so they never lie over a part of it. */
export default function MapControls(props: ControlProps) {
  return (
    <Box className="react-flow" sx={{ height: 'auto', p: 0.5, borderTop: 1, borderColor: 'divider' }}>
      <Controls orientation="horizontal" showInteractive={false} style={{ position: 'static', margin: 0, width: 'max-content' }} {...props} />
    </Box>
  );
}
