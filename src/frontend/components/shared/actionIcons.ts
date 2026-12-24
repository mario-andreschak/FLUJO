import CallSplitRounded from '@mui/icons-material/CallSplitRounded';
import ContentCopyRounded from '@mui/icons-material/ContentCopyRounded';
import DeleteOutlineRounded from '@mui/icons-material/DeleteOutlineRounded';
import EditRounded from '@mui/icons-material/EditRounded';
import PlayArrowRounded from '@mui/icons-material/PlayArrowRounded';
import PlayCircleOutlineRounded from '@mui/icons-material/PlayCircleOutlineRounded';
import RefreshRounded from '@mui/icons-material/RefreshRounded';
import ReplayRounded from '@mui/icons-material/ReplayRounded';
import RestartAltRounded from '@mui/icons-material/RestartAltRounded';
import SettingsBackupRestoreRounded from '@mui/icons-material/SettingsBackupRestoreRounded';
import StopCircleRounded from '@mui/icons-material/StopCircleRounded';
import TimelineRounded from '@mui/icons-material/TimelineRounded';
import ToggleOffRounded from '@mui/icons-material/ToggleOffRounded';
import ToggleOnRounded from '@mui/icons-material/ToggleOnRounded';
import UnarchiveRounded from '@mui/icons-material/UnarchiveRounded';
import UndoRounded from '@mui/icons-material/UndoRounded';

export const ActionIcon = {
  Branch: CallSplitRounded,
  Copy: ContentCopyRounded,
  Delete: DeleteOutlineRounded,
  Disable: ToggleOffRounded,
  Edit: EditRounded,
  Enable: ToggleOnRounded,
  GoBack: UndoRounded,
  Refresh: RefreshRounded,
  Reopen: UnarchiveRounded,
  Reset: SettingsBackupRestoreRounded,
  Restart: RestartAltRounded,
  Resume: PlayCircleOutlineRounded,
  Retry: ReplayRounded,
  Run: PlayArrowRounded,
  ShowSteps: TimelineRounded,
  Stop: StopCircleRounded,
} as const;
