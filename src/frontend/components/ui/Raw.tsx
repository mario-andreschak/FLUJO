import styles from './Raw.module.css';

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Raw data as the programs exchange it, with line breaks where it is JSON. */
export default function Raw({ text, label, scrolls = false }: {
  text: string;
  label?: string;
  /** Long data scrolls inside, so what stands below it stays near. */
  scrolls?: boolean;
}) {
  return <pre className={scrolls ? `${styles.raw} ${styles.scrolls}` : styles.raw} aria-label={label} tabIndex={0}>{prettyJson(text)}</pre>;
}
