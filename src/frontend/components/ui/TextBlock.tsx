import type { ComponentProps } from 'react';
import styles from './Raw.module.css';

export interface TextBlockProps extends Pick<ComponentProps<'pre'>, 'ref' | 'onScroll' | 'className'> {
  text: string;
  label?: string;
  /** Long text scrolls inside, so what stands below it stays near. */
  scrolls?: boolean;
}

/** Text of a file or a program, as it is. */
export default function TextBlock({ text, label, scrolls = false, className = '', ...box }: TextBlockProps) {
  return <pre {...box} className={`${styles.raw} ${scrolls ? styles.scrolls : ''} ${className}`} aria-label={label} tabIndex={0}>{text}</pre>;
}
