import styles from './Raw.module.css';

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Raw data as the programs exchange it, with line breaks where it is JSON. */
export default function Raw({ text, label }: { text: string; label?: string }) {
  return <pre className={styles.raw} aria-label={label} tabIndex={0}>{prettyJson(text)}</pre>;
}
