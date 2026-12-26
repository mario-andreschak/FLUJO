import TextBlock, { type TextBlockProps } from './TextBlock';

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

/** Raw data as the programs exchange it, with line breaks where it is JSON. */
export default function Raw({ text, ...props }: TextBlockProps) {
  return <TextBlock text={prettyJson(text)} {...props} />;
}
