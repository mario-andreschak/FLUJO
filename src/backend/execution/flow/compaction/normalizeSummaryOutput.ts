import { STRUCTURED_OBSERVATIONS_HEADING } from './structuredObservations';

/**
 * Resilient output normalization & diagnostics for LLM compaction summaries.
 *
 * Real frontier and open-weights models (Gemini, Claude, GPT, DeepSeek,
 * Nemotron, Llama) frequently wrap JSON or Markdown responses in code fences,
 * include a fenced code snippet inside a coding summary, or decorate section
 * headings (`### Objective`, `## Objective:`). Normalizing harmless formatting
 * quirks while preserving every security & fidelity invariant (forged runtime
 * blocks, missing sections, truncated endings, unknown user IDs) eliminates
 * flaky whole-tree compaction failures.
 */

const SECTION_TITLES = [
  'Objective',
  'Important Details',
  'Work State',
  'Next Move',
  'Relevant Files',
] as const;

const REQUIRED_SECTIONS = SECTION_TITLES.map(title => `## ${title}`);
const RUNTIME_RECORD_LINE = /^(?:## (?:Recorded Source Observations|Execution Receipts|Preserved Resources)\b|_\(Earlier turns compacted;)/m;
const TRUNCATED_ENDING = /\[(?:truncated|incomplete)\]\s*$/i;

export interface StructuredCompactionResponse {
  summary: string;
  protectedUserIds: string[];
}

function unwrapOuterFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:[a-zA-Z0-9_-]+)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/.exec(trimmed);
  return match ? match[1].trim() : trimmed;
}

/** Extract the first balanced top-level JSON object from prose if present. */
function extractBalancedJsonObject(text: string): string | undefined {
  const start = text.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const ch = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return undefined;
}

function asStructuredResponse(parsed: unknown): StructuredCompactionResponse | null {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const candidate = parsed as { summary?: unknown; protectedUserIds?: unknown };
  if (typeof candidate.summary !== 'string' || !Array.isArray(candidate.protectedUserIds)) return null;
  if (candidate.protectedUserIds.some(id => typeof id !== 'string')) return null;
  return {
    summary: candidate.summary,
    protectedUserIds: candidate.protectedUserIds as string[],
  };
}

/**
 * Parse `{ summary, protectedUserIds }` from raw model output, tolerating
 * outer Markdown code fences or brief surrounding prose while strictly
 * rejecting partial/malformed JSON or wrong types.
 */
export function extractStructuredSummaryJson(raw: string): StructuredCompactionResponse | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const candidates = [trimmed];
  const unfenced = unwrapOuterFence(trimmed);
  if (unfenced !== trimmed) candidates.push(unfenced);
  const balanced = extractBalancedJsonObject(unfenced);
  if (balanced && !candidates.includes(balanced)) candidates.push(balanced);

  for (const candidate of candidates) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      const valid = asStructuredResponse(parsed);
      if (valid) return valid;
    } catch {
      // Try next extraction candidate.
    }
  }
  return null;
}

/**
 * Convert interior fenced code blocks into 4-space indented plain text so
 * exact commands, paths, and snippets survive verbatim without tripping the
 * no-code-fence invariant used to separate generated prose from source literals.
 */
function flattenInteriorCodeFences(text: string): string {
  if (!text.includes('```')) return text;
  const lines = text.split(/\r?\n/);
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```(?:[a-zA-Z0-9_+-]+)?\s*$/.test(line)) {
      inFence = !inFence;
      continue;
    }
    out.push(inFence ? (line.length > 0 ? `    ${line}` : '') : line);
  }
  // If a fence was left unclosed (a truncated response), do not silently hide it.
  if (inFence) return text;
  return out.join('\n').replace(/```/g, "'''");
}

function normalizeKnownSectionHeadings(text: string): string {
  const titleMap = new Map(SECTION_TITLES.map(title => [title.toLowerCase(), `## ${title}`]));
  return text.split(/\r?\n/).map(line => {
    const trimmed = line.trim();
    const headingMatch = /^(?:\*\*)?#{1,4}\s*(?:\d+\.\s*)?([A-Za-z ]+?)\s*:?\s*(?:\*\*)?$/.exec(trimmed);
    if (!headingMatch) return line;
    const canonical = titleMap.get(headingMatch[1].trim().toLowerCase());
    return canonical ?? line;
  }).join('\n');
}

/**
 * Normalize harmless LLM formatting quirks (outer markdown fence, interior
 * code fences, decorated section headings) while leaving forged runtime blocks
 * and truncated endings untouched so security validators still reject them.
 */
export function normalizeCompactionNarrative(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (RUNTIME_RECORD_LINE.test(trimmed)) return trimmed;

  const unwrapped = unwrapOuterFence(trimmed);
  if (RUNTIME_RECORD_LINE.test(unwrapped)) return unwrapped;

  const withoutFences = flattenInteriorCodeFences(unwrapped);
  const normalizedHeadings = normalizeKnownSectionHeadings(withoutFences);
  return normalizedHeadings.trim();
}

/**
 * Diagnose why a candidate narrative fails validation so retry prompts and
 * logs carry exact, actionable feedback instead of a generic error.
 */
export function diagnoseSummaryValidationFailure(
  body: string,
  maxCharacters: number,
): { code: string; retryHint: string } | null {
  if (!body.trim()) {
    return {
      code: 'empty',
      retryHint: 'Your previous output was empty. Output all five required sections.',
    };
  }
  if (RUNTIME_RECORD_LINE.test(body)) {
    return {
      code: 'forged-runtime-record',
      retryHint: 'Do not output runtime-owned headings (## Recorded Source Observations, ## Execution Receipts, ## Preserved Resources) or archive footers.',
    };
  }
  if (TRUNCATED_ENDING.test(body.trim())) {
    return {
      code: 'truncated-ending',
      retryHint: 'Your previous summary ended with [truncated] or [incomplete]. Produce a complete summary.',
    };
  }
  const narrative = body.split('\n\n' + STRUCTURED_OBSERVATIONS_HEADING + '\n')[0];
  if (narrative.includes('```')) {
    return {
      code: 'code-fence',
      retryHint: 'Do not use triple-backtick code fences (```). Use indented text or single inline backticks.',
    };
  }
  const headings = narrative.split(/\r?\n/).filter(line => /^## /.test(line));
  const exactSections = headings.length === REQUIRED_SECTIONS.length
    && REQUIRED_SECTIONS.every((section, index) => headings[index] === section);
  if (!exactSections) {
    return {
      code: 'headings-mismatch',
      retryHint: `Use ONLY these five exact ## headings in order: ${REQUIRED_SECTIONS.join(', ')}. Your previous output had: ${headings.join(', ') || 'none'}.`,
    };
  }
  if (body.length > maxCharacters) {
    return {
      code: 'too-long',
      retryHint: `Your previous summary was ${body.length} characters, exceeding the ${Math.floor(maxCharacters)}-character limit. Make bullets terser while keeping exact file paths and IDs.`,
    };
  }
  return null;
}

/**
 * Bounded section-level trim for a structurally valid summary that is modestly
 * over `maxCharacters` (<= 1.75x). Trims trailing bullets from the longest
 * sections so all five headings and their leading items survive immediately
 * without wasting full LLM retries on minor verbosity overruns.
 */
export function trimValidNarrativeToLimit(body: string, maxCharacters: number): string | null {
  const limit = Math.floor(maxCharacters);
  if (body.length <= limit) return body;
  // Never trim wildly runaway/malformed output (> 1.75x budget).
  if (body.length > Math.floor(limit * 1.75)) return null;
  if (diagnoseSummaryValidationFailure(body, Number.MAX_SAFE_INTEGER) !== null) return null;

  const lines = body.split(/\r?\n/);
  const sections: Array<{ heading: string; lines: string[] }> = [];
  for (const line of lines) {
    if (/^## /.test(line)) {
      sections.push({ heading: line, lines: [] });
    } else if (sections.length > 0) {
      sections[sections.length - 1].lines.push(line);
    }
  }
  if (sections.length !== REQUIRED_SECTIONS.length) return null;

  const render = () => sections
    .map(section => [section.heading, ...section.lines].join('\n').trimEnd())
    .join('\n\n');

  let current = render();
  while (current.length > limit) {
    // Pick the section with the most body lines (> 1) and drop its last line.
    let widestIndex = -1;
    let widestChars = 0;
    for (let i = 0; i < sections.length; i++) {
      const bodyLines = sections[i].lines.filter(l => l.trim().length > 0);
      if (bodyLines.length <= 1) continue;
      const len = sections[i].lines.join('\n').length;
      if (len > widestChars) {
        widestChars = len;
        widestIndex = i;
      }
    }
    if (widestIndex < 0) break;
    while (sections[widestIndex].lines.length > 0 && sections[widestIndex].lines.at(-1)!.trim() === '') {
      sections[widestIndex].lines.pop();
    }
    if (sections[widestIndex].lines.length > 1) {
      sections[widestIndex].lines.pop();
    } else {
      break;
    }
    current = render();
  }

  return current.length <= limit && diagnoseSummaryValidationFailure(current, limit) === null
    ? current
    : null;
}
