import { Checkbox } from '@mui/material';
import styles from './ChatList.module.css';

type Name = { 'aria-label': string } | { 'aria-labelledby': string };

/** The box of a row while several chats are chosen. The list hears its click. */
export default function ChooseBox({ isChosen, tabIndex, ...name }: { isChosen: boolean; tabIndex: number } & Name) {
  return (
    <Checkbox
      readOnly
      disableRipple
      size="small"
      data-part="check"
      className={styles.touchable}
      checked={isChosen}
      tabIndex={tabIndex}
      slotProps={{ input: name }}
      sx={{ gridColumn: 1, m: '-2px 6px -2px -2px', p: 0.25, minWidth: 0, minHeight: 0 }}
    />
  );
}
