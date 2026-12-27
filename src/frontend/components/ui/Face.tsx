"use client";

import type { CSSProperties } from 'react';
import { Avatar } from '@mui/material';
import styles from './Face.module.css';

/** The same name has the same colour everywhere. */
const turnOf = (name: string): number => [...name].reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 360, 7);

export interface FaceProps {
  name: string;
  /** The address of a picture of them. Without one the first letter of the name stands for it. */
  picture?: string;
  size?: number;
  /** An app or another thing has corners, a person is round. */
  isThing?: boolean;
  /** The computer they are on cannot be reached. */
  isAway?: boolean;
}

/** Somebody beside their name, in a list or a talk. The name says who it is, so this is only for the eyes. */
export default function Face({ name, picture, size = 28, isThing, isAway }: FaceProps) {
  return (
    <Avatar
      component="span"
      aria-hidden
      src={picture}
      alt=""
      className={styles.face}
      data-picture={picture ? true : undefined}
      data-thing={isThing || undefined}
      data-away={isAway || undefined}
      style={{ '--size': `${size}px`, '--turn': turnOf(name) } as CSSProperties}
    >
      {[...name.trim()][0]?.toLocaleUpperCase()}
    </Avatar>
  );
}
