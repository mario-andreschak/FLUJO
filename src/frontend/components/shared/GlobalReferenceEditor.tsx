"use client";

import { distinctFlowNames, distinctModelNames } from '@/utils/shared/distinctNames';
import { mcpAppsEnabled } from '@/shared/utils/mcpClientFeatures';
import React, {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Box, Paper, Typography } from '@mui/material';
import {
  BaseEditor,
  type NodeEntry,
  createEditor,
  Descendant,
  Editor,
  Node,
  Range,
  Text,
  Transforms,
} from 'slate';
import { withHistory } from 'slate-history';
import { Editable, ReactEditor, Slate, useSlate, withReact, type RenderElementProps, type RenderLeafProps } from 'slate-react';
import {
  findPromptRefs,
  parsePromptRefPill,
  encodePromptRefPill,
  promptRefLabel,
  PromptRef,
  PromptRefKind,
  PromptReferenceSuggestion,
  createPromptReferenceSuggestion,
  encodeDynamicReference,
  encodeCurrentReference,
  parseDynamicReference,
  type DynamicReferenceField,
} from '@/utils/shared/promptRefs';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { chatService } from '@/frontend/services/chat';
import { mcpService } from '@/frontend/services/mcp';
import { extractUiResourceUri, isMcpAppMimeType, isUiResourceUri } from '@/shared/utils/mcpApps';
import type { ReferenceFileMatches } from '@/shared/types/referenceSearch';
import { readJsonEventStream } from '@/frontend/utils/jsonEventReader';
import { getSelectedWorkspace } from '@/frontend/utils/workspaceSelection';
import './PromptBuilder/promptBuilder.css';
import { useIsLookOnly } from '@/frontend/access/LookOnly';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useResetOnChange } from '@/frontend/hooks/useResetOnChange';
import { useDebouncedValue, useLater } from '@/frontend/hooks/timing';
import { agentsToChoose } from '@/shared/utils/agentsToChoose';

export interface GlobalReferenceEditorRef {
  insertText: (text: string) => void;
  focus: () => void;
}

export interface GlobalReferenceEditorProps {
  value: string;
  onChange: (value: string) => void;
  globalNames?: string[];
  /** Context-authorized tool/resource/global options for the `@` picker. */
  suggestions?: PromptReferenceSuggestion[];
  placeholder?: string;
  disabled?: boolean;
  multiline?: boolean;
  minRows?: number;
  maxRows?: number;
  /** Fixed content height for manually resized editors, in pixels. */
  height?: number;
  autoFocus?: boolean;
  bare?: boolean;
  ariaLabel?: string;
  /** Id of a list the caller shows for this field (for example chat commands). */
  ariaControls?: string;
  /** Id of that list's highlighted entry, so screen readers announce it. */
  ariaActiveDescendant?: string;
  dataTour?: string;
  containerSx?: Record<string, unknown>;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLDivElement>) => void;
  /** Load the cross-application entity/file hitlist in addition to local refs. */
  enhancedHitlist?: boolean;
  /** Direction in which the completion hitlist opens relative to the editor. */
  hitlistPlacement?: 'top' | 'bottom';
  /** Optional roots used by `@@` file search; configured MCP roots are the fallback. */
  workspaceRoots?: string[];
  /** Words shown highlighted as they are typed, e.g. "ultracode" in the chat (#1706). */
  highlightWords?: RegExp;
}

interface ReferenceElement {
  type: 'binding-reference';
  kind: PromptRefKind;
  server: string;
  name: string;
  children: CustomText[];
}

interface ParagraphElement {
  type: 'paragraph';
  children: Array<CustomText | ReferenceElement>;
}

interface CustomText {
  text: string;
  /** A word the caller asked to highlight (a decoration, never saved). */
  highlighted?: true;
}

declare module 'slate' {
  interface CustomTypes {
    Editor: BaseEditor & ReactEditor;
    Element: ParagraphElement | ReferenceElement;
    Text: CustomText;
  }
}

interface GlobalCompletion {
  query: string;
  start: number;
  end: number;
}

type AtCompletion = GlobalCompletion;

interface ActiveCompletion extends GlobalCompletion {
  range: Range;
  mode: 'at' | 'global';
  items: PromptReferenceSuggestion[];
}

export function findGlobalCompletion(text: string, offset = text.length): GlobalCompletion | null {
  const prefix = text.slice(0, offset);
  const match = prefix.match(/\$\{global:([^{}\r\n]*)$/);
  if (!match || match.index === undefined) return null;
  return { query: match[1], start: match.index, end: offset };
}

/** Detect an ordinary-text `@query` immediately before the caret. */
export function findAtCompletion(text: string, offset = text.length): AtCompletion | null {
  const prefix = text.slice(0, offset);
  const match = prefix.match(/(?:^|\s)(@@?)([^\s@{}]*)$/);
  if (!match || match.index === undefined) return null;
  // @current.* is execution-time substitution, never an entity search.
  if (match[1] === '@' && match[2].startsWith('current.')) return null;
  const atOffset = match.index + (match[0].startsWith('@') ? 0 : 1);
  return { query: `${match[1] === '@@' ? '@' : ''}${match[2]}`, start: atOffset, end: offset };
}

type HitlistScope = 'all' | 'conversation' | 'flow' | 'node' | 'model' | 'app' | 'file' | 'folder';

export function parseHitlistQuery(query: string): { scope: HitlistScope; query: string; field?: DynamicReferenceField } {
  if (query.startsWith('@')) return { scope: 'file', query: query.slice(1) };
  const long = /^(conversation|flows?|node|model|app|file|folder)(?:\.(id|name|created|updated))?(?::(.*))?$/.exec(query);
  if (long) return { scope: long[1] === 'flows' ? 'flow' : long[1] as HitlistScope,
    query: long[3] ?? '', ...(long[2] ? { field: long[2] as DynamicReferenceField } : {}) };
  const prefix: Record<string, HitlistScope> = { c: 'conversation', f: 'flow', m: 'model', a: 'app' };
  const shortcut = /^([cfma])(?::(.*))?$/i.exec(query);
  if (shortcut) return { scope: prefix[shortcut[1].toLocaleLowerCase()], query: shortcut[2] ?? '' };
  // Partial/full command names must not lose their first letter to a shortcut.
  if (['current', 'conversation', 'flow', 'flows', 'node', 'model', 'app', 'time', 'date', 'folder', 'file']
    .some(name => name.startsWith(query) || query.startsWith(`${name}.`))) return { scope: 'all', query };
  const scope = prefix[query[0]?.toLocaleLowerCase()];
  return scope ? { scope, query: query.slice(1).replace(/^:/, '') } : { scope: 'all', query };
}

function fuzzyScore(haystack: string, needle: string): number | null {
  const text = haystack.toLocaleLowerCase();
  const query = needle.trim().toLocaleLowerCase();
  if (!query) return 0;
  const contiguous = text.indexOf(query);
  if (contiguous >= 0) return contiguous;
  let at = 0;
  let score = 100;
  for (const char of query) {
    const found = text.indexOf(char, at);
    if (found < 0) return null;
    score += found - at;
    at = found + 1;
  }
  return score;
}

export function filterReferenceSuggestions(
  suggestions: PromptReferenceSuggestion[],
  query: string,
): PromptReferenceSuggestion[] {
  const seen = new Set<string>();
  return suggestions
    .map((item) => ({
      item,
      score: fuzzyScore(`${item.label} ${item.name} ${item.server} ${item.description ?? ''} ${item.searchText ?? ''}`, query),
    }))
    .filter(({ item, score }) => {
      if (score === null) return false;
      if (seen.has(item.value)) return false;
      seen.add(item.value);
      return true;
    })
    .sort((a, b) => {
      const kindOrder: Record<PromptRefKind, number> = { tool: 0, resource: 1, global: 2, runres: 3, mention: 4 };
      return Number(b.item.category === 'builtin') - Number(a.item.category === 'builtin')
        || (a.score ?? 0) - (b.score ?? 0)
        || kindOrder[a.item.kind] - kindOrder[b.item.kind]
        || a.item.label.localeCompare(b.item.label);
    })
    .map(({ item }) => item);
}

const builtInMentionSuggestions = [
  ['conversation', 'Current conversation'],
  ['flows', 'Current flow'],
  ['node', 'Current node'],
  ['model', 'Current model'],
  ['app', 'Current MCP app/server'],
  ['time', 'Current local time'],
  ['date', 'Current local date'],
  ['folder', 'Current flow folder'],
] as const;

const currentReferenceSuggestions: PromptReferenceSuggestion[] = builtInMentionSuggestions.map(([kind, description]) => ({
  kind: 'mention', server: '', name: encodeCurrentReference(kind), label: encodeCurrentReference(kind),
  value: encodeCurrentReference(kind), description, category: 'builtin',
}));

function selectHitlistSuggestions(suggestions: PromptReferenceSuggestion[], query: string): PromptReferenceSuggestion[] {
  const parsed = parseHitlistQuery(query);
  const source = suggestions.filter(item => parsed.scope === 'all'
    || item.category === parsed.scope || (parsed.scope === 'file' && item.category === 'folder')
    || (parsed.scope === 'app' && item.category === 'mcpserver'));
  return filterReferenceSuggestions(source.map(item => {
    const ref = parseDynamicReference(item.value);
    return parsed.field && ref?.target
      ? { ...item, value: encodeDynamicReference(ref.kind, ref.target, parsed.field) }
      : item;
  }), parsed.query);
}

const hitlistCache = new Map<string, { expires: number; suggestions: PromptReferenceSuggestion[]; roots: string[] }>();

function appNameFromUri(uri: string): string {
  const tail = uri.replace(/^ui:\/\//i, '').split('/').filter(Boolean).at(-1);
  if (!tail) return uri;
  try {
    return decodeURIComponent(tail).replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  } catch {
    return tail.replace(/[-_]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
  }
}

async function loadEnhancedHitlist(): Promise<{ suggestions: PromptReferenceSuggestion[]; roots: string[] }> {
  const workspace = getSelectedWorkspace();
  const cached = hitlistCache.get(workspace);
  if (cached && cached.expires > Date.now()) return cached;
  const [flows, models, conversationPage, configsResult] = await Promise.all([
    flowService.loadFlows().then(agentsToChoose).catch(() => []),
    modelService.loadModels().catch(() => []),
    chatService.listConversationPage({ limit: 50 }).catch(() => ({ items: [], total: 0, hasMore: false })),
    mcpService.loadServerConfigs().catch(() => []),
  ]);
  const configs = Array.isArray(configsResult) ? configsResult : [];
  const discoveredApps = (await Promise.all(configs
    .filter((config) => config.disabled !== true && mcpAppsEnabled(config))
    .map(async (config) => {
      const [resourceResult, toolResult] = await Promise.all([
        mcpService.listServerResources(config.name).catch(() => ({ resources: [] })),
        mcpService.listServerTools(config.name).catch(() => ({ tools: [] })),
      ]);
      const apps = new Map<string, { name: string; description?: string }>();
      for (const resource of Array.isArray(resourceResult.resources) ? resourceResult.resources : []) {
        if (!isUiResourceUri(resource.uri) || !isMcpAppMimeType(resource.mimeType)) continue;
        apps.set(resource.uri, {
          name: resource.title || resource.name || appNameFromUri(resource.uri),
          description: resource.description,
        });
      }
      for (const tool of Array.isArray(toolResult.tools) ? toolResult.tools : []) {
        const uri = extractUiResourceUri(tool._meta);
        if (uri && !apps.has(uri)) apps.set(uri, { name: appNameFromUri(uri) });
      }
      return [...apps].map(([uri, app]) => ({ ...app, uri, serverName: config.name }));
    }))).flat();
  const flowNames = distinctFlowNames(flows);
  const modelNames = distinctModelNames(models);
  const suggestions: PromptReferenceSuggestion[] = [
    ...flows.map((flow) => ({
      kind: 'mention' as const,
      server: '',
      name: flow.id,
      label: flowNames.get(flow.id)!,
      value: encodeDynamicReference('flows', flow.id),
      description: flow.description || flow.id,
      category: 'flow' as const,
    })),
    ...models.map((model) => ({
      kind: 'mention' as const,
      server: '',
      name: model.id,
      label: modelNames.get(model.id)!,
      value: encodeDynamicReference('model', model.id),
      description: model.description || model.id,
      category: 'model' as const,
    })),
    ...configs.map((config) => ({
      kind: 'mention' as const,
      server: config.name,
      name: config.name,
      label: config.name,
      value: encodeDynamicReference('app', config.name),
      description: 'MCP server',
      category: 'mcpserver' as const,
    })),
    ...discoveredApps.map((app) => ({
      kind: 'mention' as const,
      server: app.serverName,
      name: app.uri,
      label: app.name,
      value: encodeDynamicReference('app', app.uri),
      description: app.description || `${app.serverName} · ${app.uri}`,
      searchText: app.serverName,
      category: 'app' as const,
    })),
    ...conversationPage.items.map((conversation) => ({
      kind: 'mention' as const,
      server: '',
      name: conversation.id,
      label: conversation.title,
      value: encodeDynamicReference('conversation', conversation.id),
      description: conversation.id,
      category: 'conversation' as const,
    })),
  ];
  const roots = [...new Set(configs.flatMap((config) => (
    Array.isArray(config.roots) && config.roots.length > 0 ? config.roots : [config.rootPath]
  )).filter((root): root is string => typeof root === 'string' && root.trim().length > 0))];
  const result = { expires: Date.now() + 30_000, suggestions, roots };
  hitlistCache.set(workspace, result);
  return result;
}

const lineToChildren = (line: string): ParagraphElement['children'] => {
  const matches = findPromptRefs(line);
  if (matches.length === 0) return [{ text: line }];

  const children: ParagraphElement['children'] = [];
  let cursor = 0;
  for (const match of matches) {
    if (match.index > cursor) children.push({ text: line.slice(cursor, match.index) });
    children.push({
      type: 'binding-reference',
      kind: match.kind,
      server: match.server,
      name: match.name,
      children: [{ text: '' }],
    });
    cursor = match.index + match.fullMatch.length;
  }
  if (cursor < line.length) children.push({ text: line.slice(cursor) });
  return children;
};

export function deserializeReferenceValue(value: string): Descendant[] {
  const nodes = value.split('\n').map((line) => ({
    type: 'paragraph' as const,
    children: lineToChildren(line),
  }));
  return nodes.length > 0 ? nodes : [{ type: 'paragraph', children: [{ text: '' }] }];
}

export function serializeReferenceValue(nodes: Descendant[]): string {
  return nodes
    .map((node) => {
      const paragraph = node as ParagraphElement;
      return (paragraph.children || [])
        .map((child) => {
          if (Text.isText(child)) return child.text;
          return encodePromptRefPill(child.kind, child.server, child.name);
        })
        .join('');
    })
    .join('\n');
}

const referenceNode = (ref: PromptRef): ReferenceElement => ({
  type: 'binding-reference',
  kind: ref.kind,
  server: ref.server,
  name: ref.name,
  children: [{ text: '' }],
});

const insertReference = (editor: Editor, ref: PromptRef) => {
  if (!editor.selection) Transforms.select(editor, Editor.end(editor, []));
  Transforms.insertNodes(editor, referenceNode(ref));
  Transforms.move(editor);
};

/** Swaps the whole document, as Slate documents for a value set from outside. `caretAtEnd` keeps a caret for a focused editor. */
const replaceEditorContent = (editor: Editor, nodes: Descendant[], caretAtEnd: boolean) => {
  editor.children = nodes;
  const end = Editor.end(editor, []);
  editor.selection = caretAtEnd ? { anchor: end, focus: end } : null;
  editor.onChange();
};

const replaceCompletedGlobalBeforeCaret = (editor: Editor) => {
  if (!editor.selection || !Range.isCollapsed(editor.selection)) return;
  const point = editor.selection.anchor;
  const node = Node.get(editor, point.path);
  if (!Text.isText(node)) return;
  const before = node.text.slice(0, point.offset);
  const match = before.match(/\$\{global:([^}\r\n]+)\}$/);
  if (!match || match.index === undefined) return;

  const parsed = parsePromptRefPill(match[0]);
  if (!parsed) return;
  Transforms.select(editor, {
    anchor: { path: point.path, offset: match.index },
    focus: point,
  });
  Transforms.delete(editor);
  insertReference(editor, parsed);
};

const withReferencePills = (editor: BaseEditor & ReactEditor) => {
  const { isInline, isVoid, insertData, insertText } = editor;
  editor.isInline = (element) => element.type === 'binding-reference' || isInline(element);
  editor.isVoid = (element) => element.type === 'binding-reference' || isVoid(element);

  editor.insertText = (text) => {
    insertText(text);
    if (text.includes('}')) replaceCompletedGlobalBeforeCaret(editor);
  };

  editor.insertData = (data) => {
    const text = data.getData('text/plain');
    if (text && findPromptRefs(text).length > 0) {
      Transforms.insertFragment(editor, deserializeReferenceValue(text));
      return;
    }
    insertData(data);
  };

  return editor;
};

const ReferencePill = ({
  element,
  disabled,
  invalid,
  label = promptRefLabel(element),
}: {
  element: ReferenceElement;
  disabled: boolean;
  invalid: boolean;
  label?: string;
}) => {
  const editor = useSlate();
  const { t } = useI18n();
  const handoff = element.kind === 'tool' && element.server === 'handoff';
  const className =
    element.kind === 'global'
      ? 'global'
      : element.kind === 'runres'
        ? 'runres'
        : element.kind === 'resource'
          ? 'resource'
          : handoff
            ? 'handoff'
            : '';

  const remove = () => {
    if (disabled) return;
    Transforms.removeNodes(editor, { at: ReactEditor.findPath(editor, element) });
    ReactEditor.focus(editor);
  };

  return (
    <span
      contentEditable={false}
      className={`tool-reference-container ${className}${invalid ? ' invalid' : ''}`}
      title={invalid ? t('references.invalid') : encodePromptRefPill(element.kind, element.server, element.name)}
      aria-invalid={invalid || undefined}
    >
      <span className={`tool-reference ${className}${invalid ? ' invalid' : ''}`}>{label}</span>
      {!disabled && (
        <span
          className={`tool-reference-delete ${className}`}
          role="button"
          aria-label={t('references.remove', { name: label })}
          tabIndex={0}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            remove();
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              event.stopPropagation();
              remove();
            }
          }}
        >
          ×
        </span>
      )}
    </span>
  );
};

const GlobalReferenceEditor = forwardRef<GlobalReferenceEditorRef, GlobalReferenceEditorProps>(({
  value,
  onChange,
  globalNames = [],
  suggestions,
  placeholder,
  disabled: isOff = false,
  multiline = true,
  minRows = 1,
  maxRows,
  height,
  autoFocus = false,
  bare = false,
  ariaLabel,
  ariaControls,
  ariaActiveDescendant,
  dataTour,
  containerSx,
  onKeyDown,
  onPaste,
  enhancedHitlist = false,
  hitlistPlacement = 'bottom',
  workspaceRoots,
  highlightWords,
}, ref) => {
  const { t } = useI18n();
  const isLookOnly = useIsLookOnly();
  const disabled = isOff || isLookOnly;
  const editor = useMemo(() => withHistory(withReferencePills(withReact(createEditor()))), []);
  const initialValue = useMemo(() => deserializeReferenceValue(value || ''), []);
  const [completionState, setActiveCompletion] = useState<ActiveCompletion | null>(null);
  const [highlightedValue, setHighlightedValue] = useState<string | null>(null);
  const applyingExternalValue = useRef(false);
  const [enhancedSuggestions, setEnhancedSuggestions] = useState<PromptReferenceSuggestion[]>([]);
  const [configuredRoots, setConfiguredRoots] = useState<string[]>([]);
  const [asyncSuggestions, setAsyncSuggestions] = useState<PromptReferenceSuggestion[]>([]);
  const [fileSearch, setFileSearch] = useState<'searching' | 'more' | null>(null);
  // Keep selected remote files/conversations recognizable after their search closes.
  const [pickedSuggestions, setPickedSuggestions] = useState<PromptReferenceSuggestion[]>([]);

  useEffect(() => {
    // Entity/app discovery can fan out to several services. Load it on the
    // first ordinary `@` completion instead of on every mounted prompt field.
    if (!enhancedHitlist || completionState?.mode !== 'at') return;
    let cancelled = false;
    void loadEnhancedHitlist().then((result) => {
      if (cancelled) return;
      setEnhancedSuggestions(result.suggestions);
      setConfiguredRoots(result.roots);
    });
    return () => { cancelled = true; };
  }, [completionState?.mode, enhancedHitlist]);
  const pickerSuggestions = useMemo(() => {
    const globals = globalNames.map((name) => createPromptReferenceSuggestion(
      { kind: 'global', server: '', name },
      name,
    ));
    return filterReferenceSuggestions([...(enhancedHitlist ? currentReferenceSuggestions : []),
      ...(suggestions ?? []), ...globals, ...enhancedSuggestions, ...pickedSuggestions], '');
  }, [enhancedHitlist, enhancedSuggestions, globalNames, suggestions, pickedSuggestions]);
  const validatedValues = useMemo(
    () => suggestions ? new Set(pickerSuggestions.map((item) => item.value)) : null,
    [pickerSuggestions, suggestions],
  );

  // An open picker shows the cached entities and the remote content/file results
  // as they arrive, and drops stale remote matches when a later query has none,
  // without requiring another editor keystroke.
  const activeCompletion = useMemo(() => {
    if (!completionState) return null;
    const parsed = parseHitlistQuery(completionState.query);
    const remote = completionState.mode === 'at'
      && (parsed.scope === 'conversation' || parsed.scope === 'file' || parsed.scope === 'folder')
      ? asyncSuggestions
      : [];
    const items = completionState.mode === 'at'
      ? selectHitlistSuggestions([...pickerSuggestions, ...remote], completionState.query)
      : filterReferenceSuggestions(pickerSuggestions.filter(item => item.kind === 'global'), completionState.query);
    const unchanged = completionState.items.length === items.length
      && completionState.items.every((item, index) => item.value === items[index]?.value);
    return unchanged ? completionState : { ...completionState, items };
  }, [asyncSuggestions, completionState, pickerSuggestions]);
  // Results that arrive later reorder the list; the highlight stays on its entry.
  const activeIndex = Math.max(0, activeCompletion?.items.findIndex(item => item.value === highlightedValue) ?? 0);
  const hitlistId = useId();
  useEffect(() => {
    if (highlightedValue !== null) document.getElementById(`${hitlistId}-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, highlightedValue, hitlistId]);

  const updateCompletion = useCallback(() => {
    if (!editor.selection || !Range.isCollapsed(editor.selection)) {
      setActiveCompletion(null);
      return;
    }
    const point = editor.selection.anchor;
    const node = Node.get(editor, point.path);
    if (!Text.isText(node)) {
      setActiveCompletion(null);
      return;
    }
    const atCompletion = findAtCompletion(node.text, point.offset);
    const globalCompletion = findGlobalCompletion(node.text, point.offset);
    const completion = atCompletion ?? globalCompletion;
    if (!completion) {
      setActiveCompletion(null);
      return;
    }
    const mode = atCompletion ? 'at' : 'global';
    const items = mode === 'at' ? selectHitlistSuggestions(pickerSuggestions, completion.query)
      : filterReferenceSuggestions(pickerSuggestions.filter(item => item.kind === 'global'), completion.query);
    setHighlightedValue(null);
    setActiveCompletion({
      ...completion,
      mode,
      items,
      range: {
        anchor: { path: point.path, offset: completion.start },
        focus: point,
      },
    });
  }, [editor, pickerSuggestions]);

  const remoteQuery = enhancedHitlist && activeCompletion?.mode === 'at' ? parseHitlistQuery(activeCompletion.query) : null;
  const remoteSearchApplies = Boolean(remoteQuery
    && (remoteQuery.scope === 'conversation' || remoteQuery.scope === 'file' || remoteQuery.scope === 'folder')
    && remoteQuery.query.trim());
  useResetOnChange(remoteSearchApplies, (applies) => {
    if (applies) return;
    setAsyncSuggestions([]);
    setFileSearch(null);
  });
  // Remote search starts once the query has stopped changing for 160 ms.
  const remoteSearch = remoteSearchApplies && remoteQuery ? JSON.stringify([remoteQuery.scope, remoteQuery.query]) : null;
  const settledRemoteSearch = useDebouncedValue(remoteSearch, 160);
  useEffect(() => {
    const parsed = remoteQuery;
    if (!remoteSearch || settledRemoteSearch !== remoteSearch || !parsed) return;
    let cancelled = false;
    const leaving = new AbortController();
    if (parsed.scope === 'conversation') {
      void chatService.searchChats({ q: parsed.query, limit: 50, signal: leaving.signal })
        .then(({ hits }) => hits.map(({ chat }) => ({
          kind: 'mention' as const,
          server: '',
          name: chat.id,
          label: chat.title,
          value: encodeDynamicReference('conversation', chat.id),
          description: chat.id,
          // The backend matched this query against names and message content. Preserve
          // that match when the shared fuzzy filter ranks the returned rows.
          searchText: parsed.query,
          category: 'conversation' as const,
        })))
        .then((items) => { if (!cancelled) setAsyncSuggestions(items); })
        .catch(() => { if (!cancelled) setAsyncSuggestions([]); })
        .finally(() => { if (!cancelled) setFileSearch(null); });
      return () => {
        cancelled = true;
        leaving.abort();
      };
    }
    const roots = workspaceRoots?.length ? workspaceRoots : configuredRoots;
    const params = new URLSearchParams({ q: parsed.query });
    if (parsed.scope === 'folder') params.set('only', 'folders');
    if (roots.length > 0) params.set('roots', JSON.stringify(roots));
    void (async () => {
      const response = await fetch(`/api/reference-search/files?${params.toString()}`, { signal: leaving.signal });
      if (!response.ok) throw new Error(`File search answered ${response.status}`);
      await readJsonEventStream<ReferenceFileMatches>(response, (matches) => {
        if (cancelled) return;
        setAsyncSuggestions(matches.items.map((item) => ({
          kind: 'mention' as const,
          server: '',
          name: item.path,
          label: item.name,
          value: encodeDynamicReference(item.isDirectory ? 'folder' : 'file', item.path),
          description: item.path,
          category: item.isDirectory ? 'folder' as const : 'file' as const,
        })));
        setFileSearch(!matches.done ? 'searching' : matches.more ? 'more' : null);
      });
    })().catch(() => {
      if (cancelled) return;
      setAsyncSuggestions([]);
      setFileSearch(null);
    });
    return () => {
      cancelled = true;
      leaving.abort();
    };
  }, [configuredRoots, remoteSearch, settledRemoteSearch, workspaceRoots]);

  const chooseSuggestion = useCallback((item: PromptReferenceSuggestion) => {
    if (!activeCompletion) return;
    Transforms.select(editor, activeCompletion.range);
    Transforms.delete(editor);
    const parsed = parsePromptRefPill(item.value);
    if (parsed) insertReference(editor, parsed);
    setPickedSuggestions(current => [...current.filter(candidate => candidate.value !== item.value), item]);
    setActiveCompletion(null);
    ReactEditor.focus(editor);
  }, [activeCompletion, editor]);

  // ReactEditor.focus throws when the editor is not (yet) attached to the DOM, which
  // callers should never have to care about.
  const safeFocus = useCallback(() => {
    try {
      ReactEditor.focus(editor);
    } catch {
      /* editor not mounted */
    }
  }, [editor]);

  useImperativeHandle(ref, () => ({
    insertText: (text: string) => {
      const parsed = parsePromptRefPill(text);
      if (parsed) insertReference(editor, parsed);
      else editor.insertText(text);
      onChange(serializeReferenceValue(editor.children as Descendant[]));
      safeFocus();
    },
    focus: safeFocus,
  }), [editor, onChange, safeFocus]);

  const refocusLater = useLater();
  useEffect(() => {
    const current = serializeReferenceValue(editor.children as Descendant[]);
    const normalized = serializeReferenceValue(deserializeReferenceValue(value || ''));
    if (current === normalized) return;
    // Replacing the content from outside used to drop the selection, which blurs the
    // contenteditable — that is what made the chat composer lose focus after every
    // send. When the user is still in the editor we keep focus and park the caret at
    // the end of the new content instead.
    const wasFocused = ReactEditor.isFocused(editor);
    applyingExternalValue.current = true;
    replaceEditorContent(editor, deserializeReferenceValue(value || ''), wasFocused);
    if (!wasFocused) return;
    // Slate writes the DOM selection in a layout effect; refocus afterwards so the
    // caret is actually visible and the next keystroke lands in the editor.
    refocusLater(() => {
      try {
        ReactEditor.focus(editor);
      } catch {
        /* editor unmounted or detached — nothing to focus */
      }
    }, 'frame');
    return refocusLater.cancel;
  }, [editor, refocusLater, value]);

  const handleChange = useCallback((nodes: Descendant[]) => {
    if (applyingExternalValue.current) {
      applyingExternalValue.current = false;
      return;
    }
    onChange(serializeReferenceValue(nodes));
    updateCompletion();
  }, [onChange, updateCompletion]);

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    // Slate can handle synthetic paste events itself. Keep the editor and any
    // caller's paste effects behind the same native clipboard event boundary.
    if (!event.nativeEvent.isTrusted) {
      event.preventDefault();
      event.stopPropagation();
      return true;
    }
    onPaste?.(event);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // Native Select All / mouse selection can be newer than Slate's throttled
    // selectionchange handler. Reconcile it before Slate moves the caret, so a
    // fast Select All → Left collapses the selection instead of moving from the
    // previous caret. Leave composition and selections outside this editor alone.
    if (!disabled && event.nativeEvent.isTrusted && !event.nativeEvent.isComposing
      && !ReactEditor.isComposing(editor)
      && event.currentTarget.ownerDocument.activeElement === event.currentTarget) {
      if (event.key.toLowerCase() === 'a' && event.ctrlKey !== event.metaKey
        && !event.altKey && !event.shiftKey) {
        // A pending render can replace native Select All before selectionchange
        // reaches Slate. Keep the model and DOM together within this key event.
        const range = Editor.range(editor, []);
        const domRange = ReactEditor.toDOMRange(editor, range);
        event.preventDefault();
        Transforms.select(editor, range);
        const selection = event.currentTarget.ownerDocument.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(domRange);
        onKeyDown?.(event);
        return;
      }
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
        const selection = event.currentTarget.ownerDocument.getSelection();
        if (selection?.anchorNode && selection.focusNode
          && ReactEditor.hasEditableTarget(editor, selection.anchorNode)
          && ReactEditor.hasTarget(editor, selection.focusNode)) {
          const range = ReactEditor.toSlateRange(editor, selection, {
            exactMatch: false,
            suppressThrow: true,
          });
          if (range && (!editor.selection || !Range.equals(editor.selection, range))) {
            Transforms.select(editor, range);
          }
        }
      }
    }
    if (activeCompletion) {
      if (event.key === 'ArrowDown' && activeCompletion.items.length > 0) {
        event.preventDefault();
        setHighlightedValue(activeCompletion.items[(activeIndex + 1) % activeCompletion.items.length].value);
        return;
      }
      if (event.key === 'ArrowUp' && activeCompletion.items.length > 0) {
        event.preventDefault();
        setHighlightedValue(activeCompletion.items.at(activeIndex - 1)!.value);
        return;
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && activeCompletion.items[activeIndex]) {
        event.preventDefault();
        chooseSuggestion(activeCompletion.items[activeIndex]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setActiveCompletion(null);
        return;
      }
    }
    if (!multiline && event.key === 'Enter') {
      event.preventDefault();
      return;
    }
    onKeyDown?.(event);
  };

  const decorate = useCallback(([node, path]: NodeEntry) => {
    if (!highlightWords || !Text.isText(node)) return [];
    const pattern = new RegExp(highlightWords.source, highlightWords.flags.includes('g') ? highlightWords.flags : `${highlightWords.flags}g`);
    return [...node.text.matchAll(pattern)].map((match) => ({
      anchor: { path, offset: match.index ?? 0 },
      focus: { path, offset: (match.index ?? 0) + match[0].length },
      highlighted: true as const,
    }));
  }, [highlightWords]);

  const renderLeaf = useCallback(({ attributes, children, leaf }: RenderLeafProps) => (leaf.highlighted
    ? <span {...attributes} className="highlighted-word" data-highlighted-word="true">{children}</span>
    : <span {...attributes}>{children}</span>), []);

  const renderElement = useCallback(({ attributes, children, element }: RenderElementProps) => {
    if (element.type === 'binding-reference') {
      const reference = element as ReferenceElement;
      const serialized = encodePromptRefPill(reference.kind, reference.server, reference.name);
      const dynamic = reference.kind === 'mention' ? parseDynamicReference(serialized) : null;
      const selected = dynamic?.target ? pickerSuggestions.find(item => {
        const candidate = parseDynamicReference(item.value);
        return candidate?.kind === dynamic.kind && candidate.target === dynamic.target;
      }) : undefined;
      const label = selected && dynamic
        ? `@${dynamic.kind === 'flows' ? 'flow' : dynamic.kind}[${selected.label}].${dynamic.field}`
        : reference.server === 'handoff' ? pickerSuggestions.find(({ value }) => value === serialized)?.label : undefined;
      return (
        <span {...attributes} className="tool-reference-wrapper">
          <ReferencePill
            element={reference}
            disabled={disabled}
            label={label}
            invalid={validatedValues !== null && !validatedValues.has(serialized)
              && !(reference.kind === 'mention' && (() => {
                const parsed = parseDynamicReference(serialized);
                return parsed && (!parsed.target || pickerSuggestions.some(item => {
                  const allowed = parseDynamicReference(item.value);
                  return allowed?.kind === parsed.kind && allowed.target === parsed.target;
                }));
              })())}
          />
          {children}
        </span>
      );
    }
    return <p {...attributes}>{children}</p>;
  }, [disabled, pickerSuggestions, validatedValues]);

  const lineHeight = 1.5;
  const editorMinHeight = `${Math.max(1, minRows) * lineHeight}em`;
  const editorMaxHeight = maxRows ? `${Math.max(minRows, maxRows) * lineHeight}em` : undefined;

  return (
    <Box sx={{ position: 'relative', width: '100%', ...containerSx }}>
      <Box
        className={bare ? 'global-reference-editor bare' : 'global-reference-editor'}
        // Clicks that land on the frame's padding (not on the text line itself) used to
        // be swallowed, so the first click of a click-to-type looked like it did nothing.
        onMouseDown={(event) => {
          if (disabled) return;
          if (event.target !== event.currentTarget) return;
          event.preventDefault();
          try {
            // Focus first: ReactEditor.focus defers itself while the editor has
            // pending operations, so selecting before focusing would only focus a
            // tick later.
            ReactEditor.focus(editor);
            Transforms.select(editor, Editor.end(editor, []));
          } catch {
            /* editor not mounted yet */
          }
        }}
        sx={{
          border: bare ? 'none' : '1px solid',
          borderColor: 'var(--strong)',
          borderRadius: bare ? 0 : 1,
          px: bare ? 0 : 1.5,
          py: bare ? 0 : 1,
          bgcolor: disabled ? 'action.disabledBackground' : 'background.paper',
          '&:has([role="textbox"]:focus)': { borderColor: 'primary.main', outline: '2px solid', outlineColor: 'primary.main', outlineOffset: bare ? -2 : 2, '& [role="textbox"]': { outline: 'none' } },
        }}
      >
        <Slate editor={editor} initialValue={initialValue} onChange={handleChange}>
          <Editable
            className="slate-editor global-reference-editable"
            renderElement={renderElement}
            {...(highlightWords ? { decorate, renderLeaf } : {})}
            placeholder={placeholder}
            readOnly={disabled}
            autoFocus={autoFocus}
            aria-label={ariaLabel}
            aria-controls={activeCompletion ? hitlistId : ariaControls}
            aria-activedescendant={activeCompletion?.items.length ? `${hitlistId}-${activeIndex}` : ariaActiveDescendant}
            data-tour={dataTour}
            role="textbox"
            aria-readonly={disabled || undefined}
            aria-multiline={multiline}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            style={{
              height,
              minHeight: height === undefined ? editorMinHeight : height,
              maxHeight: height === undefined ? editorMaxHeight : height,
              overflowY: height !== undefined || editorMaxHeight ? 'auto' : undefined,
              whiteSpace: multiline ? 'pre-wrap' : 'nowrap',
            }}
          />
        </Slate>
      </Box>
      {activeCompletion && (
        <Paper
          elevation={8}
          id={hitlistId}
          role="listbox"
          aria-label={activeCompletion.mode === 'at' ? t('references.available') : t('references.globals')}
          sx={{
            position: 'absolute',
            zIndex: 1500,
            ...(hitlistPlacement === 'top'
              ? { bottom: '100%', mb: 0.5 }
              : { top: '100%', mt: 0.5 }),
            left: 0,
            right: 0,
            maxHeight: 240,
            overflowY: 'auto',
          }}
        >
          {activeCompletion.items.length === 0 ? (
            <Box sx={{ px: 1.5, py: 1.25 }}>
              <Typography variant="body2" color="text.secondary">
                {fileSearch === 'searching' ? t('references.searching') : t('references.none')}
              </Typography>
            </Box>
          ) : activeCompletion.items.map((item, index) => {
            const groupKey = item.category || item.kind;
            const previousGroupKey = activeCompletion.items[index - 1]?.category || activeCompletion.items[index - 1]?.kind;
            const groupLabel = item.category === 'conversation' ? t('references.group.conversations')
              : item.category === 'flow' ? t('references.group.agents')
              : item.category === 'node' ? t('references.group.steps')
              : item.category === 'model' ? t('references.group.models')
                  : item.category === 'mcpserver' ? t('references.group.mcpServers')
                    : item.category === 'app' ? t('references.group.apps')
                    : item.category === 'file' || item.category === 'folder' ? t('references.group.files')
                      : item.category === 'builtin' ? t('references.group.currentContext')
                        : item.kind === 'tool'
              ? t('references.tools')
              : item.kind === 'resource'
                ? t('references.resources')
                : item.kind === 'global'
                  ? t('references.globals')
                  : t('references.temporaryData');
            return (
              <React.Fragment key={item.value}>
                {groupKey !== previousGroupKey && (
                  <Typography
                    component="div"
                    variant="overline"
                    sx={{ px: 1.5, pt: index === 0 ? 0.75 : 1.25, color: 'text.secondary' }}
                  >
                    {groupLabel}
                  </Typography>
                )}
                <Box
                  component="button"
                  type="button"
                  tabIndex={-1}
                  id={`${hitlistId}-${index}`}
                  role="option"
                  aria-selected={index === activeIndex}
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    chooseSuggestion(item);
                  }}
                  sx={{
                    display: 'block',
                    width: '100%',
                    border: 0,
                    textAlign: 'left',
                    color: 'inherit',
                    px: 1.5,
                    py: 1,
                    cursor: 'pointer',
                    bgcolor: index === activeIndex ? 'action.selected' : 'background.paper',
                    '&:hover': { bgcolor: 'action.hover' },
                  }}
                >
                  <Typography component="div" variant="body2" sx={{ fontFamily: 'monospace' }}>
                    {item.label}
                  </Typography>
                  <Typography variant="caption" color="text.secondary" sx={{ wordBreak: 'break-all' }}>
                    {item.description || item.value}
                  </Typography>
                </Box>
              </React.Fragment>
            );
          })}
          {activeCompletion.items.length > 0 && fileSearch && (
            <Typography component="div" variant="caption" color="text.secondary" sx={{ px: 1.5, py: 1 }}>
              {fileSearch === 'searching' ? t('references.searching') : t('references.moreFiles')}
            </Typography>
          )}
        </Paper>
      )}
    </Box>
  );
});

GlobalReferenceEditor.displayName = 'GlobalReferenceEditor';

export default GlobalReferenceEditor;
