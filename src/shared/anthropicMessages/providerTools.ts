import { isRecord } from '@/shared/utils/records';
import type { LeftOutTool } from '../leftOutTools';
import { MessagesRequestError } from './wire';

type JsonObject = Record<string, unknown>;

/** A tool Anthropic defines and the calling app runs, as an ordinary tool every model can be offered (#1980). */
export interface ProvidedTool {
  name: string;
  /** The client toolset the tool is a member of. */
  toolset?: 'computer' | 'browser';
  description: string;
  parameters: JsonObject;
}

export interface ProviderTools {
  offered: ProvidedTool[];
  leftOut: LeftOutTool[];
}

interface Member {
  description: string;
  properties: Record<string, JsonObject>;
  required: string[];
}

const text = (description: string) => ({ type: 'string', description });
const count = (description: string) => ({ type: 'integer', description });
const amount = (description: string) => ({ type: 'number', description });
const numbers = (description: string) => ({ type: 'array', items: { type: 'number' }, description });

function schema(properties: Record<string, JsonObject>, required: string[]): JsonObject {
  return { type: 'object', properties, required };
}

function member(description: string, properties: Record<string, JsonObject> = {}, required = Object.keys(properties)): Member {
  return { description, properties, required };
}

const BASH = {
  description: 'Runs a command in a bash session of the app you work for and returns its output. The session stays open between calls, so folders and variables you set stay set.',
  parameters: schema({
    command: text('The command to run. Required unless restart is true.'),
    restart: { type: 'boolean', description: 'Set to true to start the session anew.' },
  }, []),
};

const EDIT_FIELDS = {
  view_range: { type: 'array', items: { type: 'integer' }, description: 'view: the first and last line to show, such as [1, 50]. A last line of -1 means the end of the file.' },
  file_text: text('create: the whole text of the new file.'),
  old_str: text('str_replace: the text to replace. It must match exactly and appear only once.'),
  new_str: text('str_replace: the text to put in its place. Leave it out to delete the old text.'),
  insert_line: count('insert: the line after which to insert the text. 0 is the beginning of the file.'),
  insert_text: text('insert: the text to insert.'),
};

function textEditor(type: string, tool: JsonObject): Omit<ProvidedTool, 'name'> {
  const undo = type < 'text_editor_20250429';
  const limit = typeof tool.max_characters === 'number' ? ` view shows at most ${tool.max_characters} characters of a file.` : '';
  return {
    description: `Views, creates and edits text files of the app you work for. view shows a file with line numbers, or lists a folder.${undo ? ' undo_edit takes back the last edit of a file.' : ''}${limit}`,
    parameters: schema({
      command: { type: 'string', enum: ['view', 'create', 'str_replace', 'insert', ...(undo ? ['undo_edit'] : [])] },
      path: text('The file or folder.'),
      ...EDIT_FIELDS,
    }, ['command', 'path']),
  };
}

const MEMORY = {
  description: 'Keeps notes in files under /memories that are still there in later conversations. View /memories before you do anything else to see earlier progress, '
    + 'and write down progress and decisions as you work: only what is written there is kept.',
  parameters: schema({
    command: { type: 'string', enum: ['view', 'create', 'str_replace', 'insert', 'delete', 'rename'] },
    path: text('The file or folder, starting with /memories. Every command except rename needs it.'),
    ...EDIT_FIELDS,
    old_path: text('rename: the file or folder to rename.'),
    new_path: text('rename: its new path.'),
  }, ['command']),
};

const HELD_KEYS = text('Keys to hold down meanwhile, such as "shift" or "ctrl+shift".');
const POINT = numbers('[x, y] in pixels of the screenshot. Leave it out for the current position of the mouse.');
const SCROLL_DIRECTION = { type: 'string', enum: ['up', 'down', 'left', 'right'] };
const click = (description: string) => member(description, { coordinate: POINT, text: HELD_KEYS }, []);

const COMPUTER_MEMBERS: Record<string, Member> = {
  screenshot: member('Takes a screenshot of the screen.'),
  key: member('Presses a key or a key combination, such as "Return", "ctrl+s" or "alt+Tab".', { text: text('The key or combination.'), repeat: count('How many times to press it. 1 when left out.') }, ['text']),
  type: member('Types text on the keyboard.', { text: text('The text to type.') }),
  cursor_position: member('Returns the position of the mouse in pixels of the screenshot.'),
  mouse_move: member('Moves the mouse without clicking.', { coordinate: numbers('[x, y] in pixels of the screenshot.') }),
  left_click: click('Clicks the left mouse button.'),
  left_click_drag: member('Drags with the left mouse button.', {
    start_coordinate: numbers('[x, y] where the drag starts.'), coordinate: numbers('[x, y] where the drag ends.'), text: HELD_KEYS,
  }, ['start_coordinate', 'coordinate']),
  right_click: click('Clicks the right mouse button.'),
  middle_click: click('Clicks the middle mouse button.'),
  double_click: click('Clicks the left mouse button twice.'),
  triple_click: click('Clicks the left mouse button three times.'),
  left_mouse_down: member('Presses the left mouse button at the current position and holds it.'),
  left_mouse_up: member('Lets go of the left mouse button.'),
  scroll: member('Turns the mouse wheel.', { scroll_direction: SCROLL_DIRECTION, scroll_amount: amount('How many steps of the wheel.'), coordinate: POINT, text: HELD_KEYS }, ['scroll_direction', 'scroll_amount']),
  hold_key: member('Holds a key or key combination down.', { text: text('The key or combination.'), duration: amount('How long, in seconds.') }),
  wait: member('Waits, for example until a program has loaded.', { duration: amount('How long, in seconds.') }),
  zoom: member('Takes a larger screenshot of one part of the screen, to read small text.', { region: numbers('[x0, y0, x1, y1]: the top left and bottom right corner of the part, in pixels of the whole screenshot.') }),
};

const FIRST_COMPUTER_ACTIONS = ['key', 'type', 'mouse_move', 'left_click', 'left_click_drag', 'right_click', 'middle_click', 'double_click', 'screenshot', 'cursor_position'];

/** `computer_20251124` and older: one tool whose `action` names what to do. */
function computer(type: string, tool: JsonObject): Omit<ProvidedTool, 'name'> {
  const actions = Object.keys(COMPUTER_MEMBERS).filter(action =>
    action === 'zoom' ? tool.enable_zoom === true : type >= 'computer_20250124' || FIRST_COMPUTER_ACTIONS.includes(action));
  const { repeat: _repeat, ...properties } = Object.assign({}, ...actions.map(action => COMPUTER_MEMBERS[action].properties)) as Record<string, JsonObject>;
  const screen = tool.display_width_px && tool.display_height_px ? `The screen is ${tool.display_width_px} x ${tool.display_height_px} pixels. ` : '';
  return {
    description: `Controls the computer of the app you work for with mouse and keyboard. ${screen}Actions:\n`
      + actions.map(action => `- ${action}: ${COMPUTER_MEMBERS[action].description}`).join('\n'),
    parameters: schema({
      action: { type: 'string', enum: actions },
      ...properties,
      coordinate: numbers('[x, y] in pixels of the screenshot. Clicks and scroll without it happen at the current position of the mouse.'),
      text: text('type: the text to type. key and hold_key: the key or combination. Clicks and scroll: keys to hold down meanwhile.'),
    }, ['action']),
  };
}

const TAB = { tab_id: text('The tab to use. The active tab when left out.') };
const REF = { type: 'string', description: 'The reference of an element, such as "ref_7", from read_page or find.' };
const X = amount('Pixels from the left edge of the page view.');
const Y = amount('Pixels from the top edge of the page view.');
const PLACE = {
  type: 'object', description: 'Where: {"type": "coordinate", "x": ..., "y": ...} or {"type": "ref", "ref": ...}.',
  properties: { type: { type: 'string', enum: ['coordinate', 'ref'] }, x: X, y: Y, ref: REF }, required: ['type'],
};
const SPOT = {
  type: 'object', description: 'A place in the page view: {"type": "coordinate", "x": ..., "y": ...}.',
  properties: { type: { type: 'string', enum: ['coordinate'] }, x: X, y: Y }, required: ['type', 'x', 'y'],
};
const ELEMENT = {
  type: 'object', description: 'An element: {"type": "ref", "ref": ...}.',
  properties: { type: { type: 'string', enum: ['ref'] }, ref: REF }, required: ['type', 'ref'],
};

function inTab(description: string, properties: Record<string, JsonObject> = {}, required = Object.keys(properties)): Member {
  return member(description, { ...properties, ...TAB }, required);
}

const pageClick = (description: string) => inTab(description, { target: PLACE, modifiers: HELD_KEYS }, ['target']);

const BROWSER_MEMBERS: Record<string, Member> = {
  navigate: inTab('Opens an address in the browser, or goes through its history.', { url: text('The address, or "back", "forward" or "reload".') }),
  list_tabs: member('Lists the open tabs.'),
  new_tab: member('Opens a new empty tab.'),
  switch_tab: member('Makes a tab the active one.', { tab_id: text('The tab.') }),
  close_tab: member('Closes a tab.', { tab_id: text('The tab.') }),
  read_page: inTab('Returns the structure of the page with a reference for each element, for use as a target.', {
    depth: count('How deep to read. 15 when left out.'),
    filter: { type: 'string', enum: ['all', 'interactive'], description: 'interactive: only elements a person can use. all: also elements outside the view.' },
    ref: text('Read only this element and what is in it.'),
  }, []),
  get_page_text: inTab('Returns the visible text of the page.'),
  read_console: inTab('Returns the new console messages of the page.'),
  read_network: inTab('Returns the new network requests of the page.'),
  find: inTab('Finds elements by a description, such as "search bar", and returns their references.', { query: text('What to find.') }),
  form_input: inTab('Sets the value of a form field.', {
    target: ELEMENT,
    value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }], description: 'The value. true or false for a checkbox, the option for a select.' },
  }),
  file_upload: inTab('Chooses files in a file field. Give paths or document_ids.', {
    target: ELEMENT,
    paths: { type: 'array', items: { type: 'string' }, description: 'Paths on the computer the browser runs on.' },
    document_ids: { type: 'array', items: { type: 'string' }, description: 'Ids of files the app has ready.' },
  }, ['target']),
  scroll_to: inTab('Scrolls until an element is in view.', { target: ELEMENT }),
  screenshot: inTab('Takes a screenshot of the page view.'),
  zoom: inTab('Takes a larger screenshot of one part of the page view, to read small text.', { region: numbers('[x0, y0, x1, y1]: the top left and bottom right corner of the part, in pixels of the page view.') }),
  left_click: pageClick('Clicks the left mouse button.'),
  right_click: pageClick('Clicks the right mouse button.'),
  middle_click: pageClick('Clicks the middle mouse button.'),
  double_click: pageClick('Clicks the left mouse button twice.'),
  triple_click: pageClick('Clicks the left mouse button three times, which usually selects a paragraph.'),
  hover: inTab('Moves the mouse over a place without clicking.', { target: PLACE }),
  left_click_drag: inTab('Drags with the left mouse button.', { from: SPOT, target: SPOT }),
  left_mouse_down: inTab('Presses the left mouse button and holds it.', { target: SPOT }),
  left_mouse_up: inTab('Lets go of the left mouse button.', { target: SPOT }),
  mouse_move: inTab('Moves the mouse without clicking.', { target: SPOT }),
  scroll: inTab('Turns the mouse wheel at a place.', { target: SPOT, scroll_direction: SCROLL_DIRECTION, scroll_amount: amount('How many steps of the wheel, 1 to 10. 3 when left out.') }, ['target', 'scroll_direction']),
  type: inTab('Types text where the keyboard focus is.', { text: text('The text to type.') }),
  key: inTab('Presses a key or key combination, such as "Return" or "ctrl+a", or several one after the other with spaces between.', { text: text('The keys.'), repeat: count('How many times. 1 when left out.') }, ['text']),
  hold_key: inTab('Holds a key or key combination down.', { text: text('The key or combination.'), duration: amount('How long, in seconds. At most 30.') }),
  wait: inTab('Waits.', { duration: amount('How long, in seconds. At most 30.') }),
  javascript_exec: inTab('Runs JavaScript in the page and returns the value of the last expression. Do not use return.', { text: text('The JavaScript.') }),
};
const OFF_UNLESS_ENABLED = new Set(['javascript_exec', 'file_upload', 'read_console', 'read_network']);

function toolset(name: 'computer' | 'browser', members: Record<string, Member>, type: string, tool: JsonObject): ProviderTools {
  const configs = isRecord(tool.configs) ? tool.configs : {};
  const offered = Object.entries(members).flatMap(([memberName, { description, properties, required }]) => {
    const config = configs[memberName];
    const enabled = isRecord(config) && typeof config.enabled === 'boolean' ? config.enabled : name === 'computer' || !OFF_UNLESS_ENABLED.has(memberName);
    return enabled ? [{ name: memberName, toolset: name, description, parameters: schema(properties, required) }] : [];
  });
  const leftOut = Object.entries(configs)
    .filter(([memberName, config]) => !Object.hasOwn(members, memberName) && isRecord(config) && config.enabled !== false)
    .map(([memberName]) => ({ type, name: memberName }));
  return { offered, leftOut };
}

/**
 * The tools behind a typed entry of `tools`, and what FLUJO cannot offer of it. Types match without their date, so a
 * newer version of a known tool keeps working.
 */
export function providerTools(type: string, tool: JsonObject, param: string): ProviderTools {
  const family = /^(.+)_\d{8}$/.exec(type)?.[1];
  if (family === 'computer_toolset') return toolset('computer', COMPUTER_MEMBERS, type, tool);
  if (family === 'browser_toolset') return toolset('browser', BROWSER_MEMBERS, type, tool);
  const provided = family === 'bash' ? BASH
    : family === 'text_editor' ? textEditor(type, tool)
      : family === 'memory' ? MEMORY
        : family === 'computer' ? computer(type, tool) : undefined;
  const name = typeof tool.name === 'string' ? tool.name : undefined;
  if (!provided) return { offered: [], leftOut: [{ type, name: name ?? (typeof tool.mcp_server_name === 'string' ? tool.mcp_server_name : undefined) }] };
  if (!name) throw new MessagesRequestError(`${param}.name: a tool needs a name.`, `${param}.name`);
  return { offered: [{ name, ...provided }], leftOut: [] };
}

const DOWNLOAD_EVENTS: Record<string, string> = { download_started: 'Download started', download_completed: 'Download completed', download_failed: 'Download failed' };

/** What a `browser_state` block of a result says, as text: the model sees no block, and Anthropic's own API renders it too. */
export function browserStateText(block: JsonObject): string {
  const tabs = Array.isArray(block.tabs) ? block.tabs.filter(isRecord) : [];
  const changes = Array.isArray(block.state_changes) ? block.state_changes.filter(isRecord) : [];
  return [
    ...changes.map(({ type, ...change }) => `${type === 'tab_opened' ? 'New tab' : DOWNLOAD_EVENTS[String(type)] ?? String(type)}: ${JSON.stringify(change)}`),
    tabs.length > 0 ? 'Open tabs:' : 'No tabs are open.',
    ...tabs.map(tab => `- tab_id ${JSON.stringify(tab.tab_id)}: ${JSON.stringify(tab.title)} ${JSON.stringify(tab.url)}${tab.active === true ? ' (active)' : ''}`),
  ].join('\n');
}
