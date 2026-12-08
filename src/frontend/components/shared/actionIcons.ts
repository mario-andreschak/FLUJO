import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import EditRounded from '@mui/icons-material/EditRounded';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import ReplayRounded from '@mui/icons-material/ReplayRounded';
import RestartAltRounded from '@mui/icons-material/RestartAltRounded';
import SettingsBackupRestoreRounded from '@mui/icons-material/SettingsBackupRestoreRounded';
import StopRounded from '@mui/icons-material/StopRounded';
import TimelineRounded from '@mui/icons-material/TimelineRounded';
import ToggleOffRounded from '@mui/icons-material/ToggleOffRounded';
import ToggleOnRounded from '@mui/icons-material/ToggleOnRounded';

export const ActionIcon = {
  Copy: ContentCopyRounded,
  Delete: DeleteOutlineRounded,
  Disable: ToggleOffRounded,
  Edit: EditRounded,
  Enable: ToggleOnRounded,
  Refresh: RefreshRounded,
  Reset: SettingsBackupRestoreRounded,
  Restart: RestartAltRounded,
  Retry: ReplayRounded,
  Run: PlayArrowRounded,
  ShowSteps: TimelineRounded,
  Stop: StopRounded,
} as const;
