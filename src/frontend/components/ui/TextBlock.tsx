import styles from './Raw.module.css';

export interface TextBlockProps {
  text: string;
  label?: string;
  /** Long text scrolls inside, so what stands below it stays near. */
  scrolls?: boolean;
}

/** Text of a file or a program, as it is. */
export default function TextBlock({ text, label, scrolls = false }: TextBlockProps) {
  return <pre className={scrolls ? `${styles.raw} ${styles.scrolls}` : styles.raw} aria-label={label} tabIndex={0}>{text}</pre>;
}
