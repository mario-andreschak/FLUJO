"use client";

import partition from 'lodash/partition';
import uniqBy from 'lodash/uniqBy';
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
import { OptionList, optionId } from '@/frontend/components/ui/OptionList';
import { isFound, type Option } from '@/frontend/components/ui/options';
import { useOptionKeys } from '@/frontend/components/ui/useOptionKeys';
import type { Translator } from '@/frontend/i18n';
import { shownServerName } from '@/frontend/utils/shownServerName';
import { compareNames } from '@/utils/shared/compareNames';
import { placeOfGroup, referenceGroup } from './referenceOptions';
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
import { pageWords } from '@/frontend/i18n/pageWords';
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
  /** A `/` opens the list as well. Not for fields whose value may begin with one, like the path of a file. */
  opensWithSlash?: boolean;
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
}

export function findGlobalCompletion(text: string, offset = text.length): GlobalCompletion | null {
  const prefix = text.slice(0, offset);
  const match = prefix.match(/\$\{global:([^{}\r\n]*)$/);
  if (!match || match.index === undefined) return null;
  return { query: match[1], start: match.index, end: offset };
}

/** What is typed behind an `@`, or behind a `/` where the field takes that too, right before the caret. */
export function findAtCompletion(text: string, offset = text.length, withSlash = false): AtCompletion | null {
  const prefix = text.slice(0, offset);
  const match = prefix.match(withSlash ? /(?:^|\s)(?:(@@?)([^\s@{}]*)|\/([^\s@{}/]*))$/ : /(?:^|\s)(@@?)([^\s@{}]*)$/);
  if (!match || match.index === undefined) return null;
  // @current.* is execution-time substitution, never an entity search.
  if (match[1] === '@' && match[2].startsWith('current.')) return null;
  const start = match.index + (/^\s/.test(match[0]) ? 1 : 0);
  return { query: match[1] ? `${match[1].slice(1)}${match[2]}` : match[3], start, end: offset };
}

type HitlistScope = 'all' | 'conversation' | 'flow' | 'node' | 'model' | 'app' | 'file' | 'folder';

export function parseHitlistQuery(query: string): { scope: HitlistScope; query: string; field?: DynamicReferenceField } {
  if (query.startsWith('@')) return { scope: 'file', query: query.slice(1) };
  const long = /^(conversation|flows?|node|model|app|file|folder)(?=[.:])(?:\.(id|name|created|updated))?(?::(.*))?$/.exec(query);
  if (long) return { scope: long[1] === 'flows' ? 'flow' : long[1] as HitlistScope,
    query: long[3] ?? '', ...(long[2] ? { field: long[2] as DynamicReferenceField } : {}) };
  const prefix: Record<string, HitlistScope> = { c: 'conversation', f: 'flow', m: 'model', a: 'app' };
  const shortcut = /^([cfma]):(.*)$/i.exec(query);
  if (shortcut) return { scope: prefix[shortcut[1].toLocaleLowerCase()], query: shortcut[2] };
  return { scope: 'all', query };
}

/** What fits to the words that were typed, group by group. Names that begin with them come first. */
export function filterReferenceSuggestions(
  suggestions: PromptReferenceSuggestion[],
  query: string,
): PromptReferenceSuggestion[] {
  const typed = query.trim().toLocaleLowerCase();
  const distance = ({ label }: PromptReferenceSuggestion) => {
    const at = label.toLocaleLowerCase().indexOf(typed);
    return at < 0 ? 2 : Math.min(at, 1);
  };
  return uniqBy(suggestions, 'value')
    .filter(({ label, name, server, description, searchText }) => isFound(typed, label, name, server, description, searchText))
    .sort((one, other) => placeOfGroup(one) - placeOfGroup(other) || distance(one) - distance(other)
      || compareNames(one.label, other.label));
}

const currentReferences = ['conversation', 'flows', 'node', 'model', 'app', 'time', 'date', 'folder'] as const;

const currentReferenceSuggestions = (t: Translator): PromptReferenceSuggestion[] => currentReferences.map(kind => ({
  kind: 'mention', server: '', name: encodeCurrentReference(kind), label: t(`agentBuild.refs.current.${kind}`),
  value: encodeCurrentReference(kind), description: encodeCurrentReference(kind), category: 'builtin',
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
      description: flow.description,
      category: 'flow' as const,
    })),
    ...models.map((model) => ({
      kind: 'mention' as const,
      server: '',
      name: model.id,
      label: modelNames.get(model.id)!,
      value: encodeDynamicReference('model', model.id),
      description: model.description,
      category: 'model' as const,
    })),
    ...configs.map((config) => ({
      kind: 'mention' as const,
      server: config.name,
      name: config.name,
      label: config.shownName || config.name,
      value: encodeDynamicReference('app', config.name),
      category: 'mcpserver' as const,
    })),
    ...discoveredApps.map((app) => ({
      kind: 'mention' as const,
      server: app.serverName,
      name: app.uri,
      label: app.name,
      value: encodeDynamicReference('app', app.uri),
      description: app.description || shownServerName(configs, app.serverName),
      searchText: app.serverName,
      category: 'app' as const,
    })),
    ...conversationPage.items.map((conversation) => ({
      kind: 'mention' as const,
      server: '',
      name: conversation.id,
      label: conversation.title,
      value: encodeDynamicReference('conversation', conversation.id),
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
  opensWithSlash = false,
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
  const [openedPlace, setOpenedPlace] = useState<string>();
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
    return filterReferenceSuggestions([...(enhancedHitlist ? currentReferenceSuggestions(t) : []),
      ...(suggestions ?? []), ...globals, ...enhancedSuggestions, ...pickedSuggestions], '');
  }, [enhancedHitlist, enhancedSuggestions, globalNames, suggestions, pickedSuggestions, t]);
  const validatedValues = useMemo(
    () => suggestions ? new Set(pickerSuggestions.map((item) => item.value)) : null,
    [pickerSuggestions, suggestions],
  );

  const activeCompletion = completionState;
  const parsedQuery = useMemo(() => activeCompletion?.mode === 'at' ? parseHitlistQuery(activeCompletion.query) : null, [activeCompletion]);
  const found = useMemo(() => {
    if (!activeCompletion) return [];
    return parsedQuery
      ? selectHitlistSuggestions([...pickerSuggestions, ...asyncSuggestions], activeCompletion.query)
      : filterReferenceSuggestions(pickerSuggestions.filter(item => item.kind === 'global'), activeCompletion.query);
  }, [activeCompletion, asyncSuggestions, parsedQuery, pickerSuggestions]);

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
    const atCompletion = findAtCompletion(node.text, point.offset, opensWithSlash);
    const globalCompletion = findGlobalCompletion(node.text, point.offset);
    const completion = atCompletion ?? globalCompletion;
    if (!completion) {
      setActiveCompletion(null);
      return;
    }
    setActiveCompletion({
      ...completion,
      mode: atCompletion ? 'at' : 'global',
      range: {
        anchor: { path: point.path, offset: completion.start },
        focus: point,
      },
    });
  }, [editor, opensWithSlash]);

  const remoteQuery = enhancedHitlist ? parsedQuery : null;
  const remoteScope = remoteQuery?.scope;
  const roots = workspaceRoots?.length ? workspaceRoots : configuredRoots;
  const remoteSearchApplies = Boolean(remoteQuery?.query.trim())
    && (remoteScope === 'conversation' || remoteScope === 'file' || remoteScope === 'folder' || (remoteScope === 'all' && roots.length > 0));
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

  const place = activeCompletion && `${activeCompletion.range.anchor.path}:${activeCompletion.start}`;
  const isTechnicalOpen = place !== null && (place === openedPlace || (parsedQuery !== null && parsedQuery.scope !== 'all'));
  const [technical, plain] = partition(found, item => referenceGroup(item).isTechnical);
  const asOption = (item: PromptReferenceSuggestion): Option => ({
    id: item.value,
    name: item.label,
    note: item.description,
    icon: referenceGroup(item).icon,
    group: t(referenceGroup(item).name),
    pick: () => chooseSuggestion(item),
  });
  const options = [
    ...plain.map(asOption),
    ...isTechnicalOpen ? technical.map(asOption) : technical.length > 0 ? [{
      id: 'technical', name: t('agentBuild.refs.technical'), note: t('agentBuild.refs.technical.about'), group: t('agentBuild.refs.more'), isGuess: true,
      pick: () => setOpenedPlace(place ?? undefined),
    }] : [],
  ];
  const { index: activeIndex, mark, onKey } = useOptionKeys(options, activeCompletion ? `${place} ${activeCompletion.query}` : undefined);
  const hitlistId = useId();
  const isListOpen = activeCompletion !== null && (options.length > 0 || fileSearch === 'searching');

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
    if (isListOpen) {
      if (onKey(event)) return;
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
        ? dynamic.field === 'id' ? selected.label : `@${dynamic.kind === 'flows' ? 'flow' : dynamic.kind}[${selected.label}].${dynamic.field}`
        : reference.server === 'handoff' || reference.kind === 'resource' ? pickerSuggestions.find(({ value }) => value === serialized)?.label : undefined;
      return (
        <span {...attributes} className="tool-reference-wrapper">
          <ReferencePill
            element={reference}
            disabled={disabled}
            label={label}
            invalid={validatedValues !== null && !validatedValues.has(serialized) && !['mention', 'var', 'kv'].includes(reference.kind)}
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
            aria-controls={isListOpen ? hitlistId : ariaControls}
            aria-activedescendant={isListOpen && options[activeIndex] ? optionId(hitlistId, activeIndex) : ariaActiveDescendant}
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
              ...(multiline
                ? { overflowY: height !== undefined || editorMaxHeight ? 'auto' : undefined, whiteSpace: 'pre-wrap' }
                : { overflow: 'hidden', whiteSpace: 'nowrap' }),
            }}
          />
        </Slate>
      </Box>
      {isListOpen && (
        <Paper
          variant="outlined"
          sx={{
            position: 'absolute',
            zIndex: 1500,
            ...(hitlistPlacement === 'top'
              ? { bottom: '100%', mb: 0.5 }
              : { top: '100%', mt: 0.5 }),
            left: 0,
            right: 0,
            p: 0.75,
            borderRadius: 1.5,
            bgcolor: 'var(--raised)',
            maxHeight: 'min(360px, 45dvh)',
            overflowY: 'auto',
          }}
        >
          <OptionList id={hitlistId} label={t('references.available')} options={options} marked={activeIndex} onMark={mark} />
          {fileSearch && (
            <Typography role="status" variant="body2" color="textSecondary" sx={{ px: 1.25, py: 1 }}>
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
