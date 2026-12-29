/** The rows of the controls page: what each action is called, its task, its gesture and the keys that reach it. */

import {
  ACTION_GROUPS,
  type ActionListing,
  type Binding,
  type BindingRegistry,
  bindingIsDebugOnly,
  type Chord,
  contextsForRun,
  FIXED_BUTTONS,
  type InputContext,
  NATIVE_INPUTS,
  POINTER_ACTIONS,
} from '@skelly/engine/input';

/** Tasks, in the order the page lists them. */
export const CONTROL_GROUPS = [...ACTION_GROUPS, 'debug', 'browser'] as const;
export type ControlGroup = (typeof CONTROL_GROUPS)[number];

type RowText = Omit<ActionListing, 'group'> & { readonly group: ControlGroup };

export interface ControlRow extends RowText {
  readonly id: string;
  /** The whole rule of the action, for hover and focus. */
  readonly detail: string;
  /** Whether its keys can be changed; a pointer gesture and a browser key are fixed. */
  readonly editable: boolean;
  /** Each alternative's label, in the registry's order. */
  readonly keys: readonly string[];
  readonly contexts: readonly InputContext[];
}

/** A label's key when it is one lower-case letter, alone or behind a modifier. */
const LOWER_LETTER = /(?<=^|\+ )\p{Ll}$/u;
/**
 * A key as the page names it. A right-hand modifier is told apart from the left one, which the game's short label does
 * not do, and a letter is written as a keyboard prints it, where a layout map gives it in lower case.
 */
export const sideLabel = (chord: Chord, label: string): string => {
  const printed = label.replace(LOWER_LETTER, (letter) => letter.toUpperCase());
  return chord.code.endsWith('Right') && !chord.code.startsWith('Arrow') ? `Right ${printed}` : printed;
};

const developmentText = ({ description }: Binding): RowText => ({
  group: 'debug',
  name: description,
  cap: description,
});

const boundRow = (registry: BindingRegistry, binding: Binding, debugRun: boolean): ControlRow => ({
  ...(binding.debug || bindingIsDebugOnly(binding) || !binding.listing ? developmentText(binding) : binding.listing),
  id: binding.id,
  detail: binding.description,
  editable: true,
  keys: registry
    .chords(binding.id)
    .map((chord, index) => sideLabel(chord, registry.alternativeLabel(binding.id, index))),
  contexts: contextsForRun(binding, debugRun),
});

/** `browserCap` is what a drawn key says when the browser keeps it. */
export const controlRows = (registry: BindingRegistry, browserCap: string, debugRun = false): ControlRow[] => [
  ...registry.bindings
    .filter((binding) => debugRun || !bindingIsDebugOnly(binding))
    .map((binding) => boundRow(registry, binding, debugRun)),
  ...POINTER_ACTIONS.map(
    (action): ControlRow => ({
      ...action.listing,
      id: action.id,
      detail: action.description,
      editable: false,
      keys: [registry.label(action.id)],
      contexts: action.contexts,
    }),
  ),
  ...NATIVE_INPUTS.map(
    (native): ControlRow => ({
      group: 'browser',
      name: native.description,
      cap: browserCap,
      id: `browser.${native.code}`,
      detail: native.description,
      editable: false,
      keys: [native.code],
      contexts: [],
    }),
  ),
];

/** The rows whose name, task, gesture, rule or keys hold what was typed. */
export const searchControlRows = (
  rows: readonly ControlRow[],
  query: string,
  groupTitle: (group: ControlGroup) => string,
): readonly ControlRow[] => {
  const needle = query.trim().toLowerCase();
  return needle === ''
    ? rows
    : rows.filter((row) =>
        [row.name, groupTitle(row.group), row.gesture ?? '', row.detail, ...row.keys].some((part) =>
          part.toLowerCase().includes(needle),
        ),
      );
};

export const CONTROL_TABS = ['foot', 'driving', 'menus', 'debug'] as const;
export type ControlTab = (typeof CONTROL_TABS)[number];

const TAB_CONTEXTS: Readonly<Record<Exclude<ControlTab, 'debug'>, readonly InputContext[]>> = {
  foot: ['play', 'carrying', 'picking', 'noclip', 'build'],
  driving: ['driving', 'seated'],
  menus: ['title', 'menu', 'inventory', 'reading', 'interrupted', 'spawn', 'debug-panel', 'review-map'],
};

/** Whether a row's action is one of those a tab draws on its keyboard. */
export const onControlTab = (row: ControlRow, tab: ControlTab): boolean => {
  if (tab === 'debug' || row.group === 'debug') {
    return tab === 'debug' && row.group === 'debug';
  }
  return row.group === 'browser' || row.contexts.some((context) => TAB_CONTEXTS[tab].includes(context));
};

export interface KeyUse {
  readonly row: ControlRow;
  /** Which of the row's keys this is. */
  readonly alternative: number;
}

const NATIVE_PREFIX = 'browser.';
const POINTER_CODES: Readonly<Record<string, string>> = Object.fromEntries(
  FIXED_BUTTONS.flatMap(({ code, pointerAction }) => (pointerAction ? [[pointerAction, code]] : [])),
);

/** What each physical key or mouse button does on one tab. */
export const controlKeyUses = (
  registry: BindingRegistry,
  rows: readonly ControlRow[],
  tab: ControlTab,
): ReadonlyMap<string, readonly KeyUse[]> => {
  const uses = new Map<string, KeyUse[]>();
  const add = (code: string, row: ControlRow, alternative: number) =>
    uses.set(code, [...(uses.get(code) ?? []), { row, alternative }]);
  for (const row of rows.filter((candidate) => onControlTab(candidate, tab))) {
    if (row.editable) {
      for (const [alternative, chord] of registry.chords(row.id).entries()) {
        add(chord.code, row, alternative);
      }
    } else if (row.id.startsWith(NATIVE_PREFIX)) {
      add(row.id.slice(NATIVE_PREFIX.length), row, 0);
    } else if (POINTER_CODES[row.id]) {
      add(POINTER_CODES[row.id]!, row, 0);
    }
  }
  return uses;
};

export interface ControlsPageAddress {
  /** Opened from a running game, which stays open in its own tab. */
  readonly fromGame: boolean;
  readonly debug: boolean;
  /** The actions the page opens on, a tutorial step's; empty for the whole list. */
  readonly actions: readonly string[];
}

/** The controls page's address as the game links to it, relative to the game's own page. */
export const controlsPageHref = ({ debug = false, actions = [] }: Partial<ControlsPageAddress> = {}): string => {
  const query = new URLSearchParams({ from: 'game' });
  if (debug) {
    query.set('debug', '1');
  }
  if (actions.length > 0) {
    query.set('actions', actions.join(','));
  }
  return `./controls.html?${query}`;
};

export const controlsPageAddress = (search: string): ControlsPageAddress => {
  const query = new URLSearchParams(search);
  return {
    fromGame: query.get('from') === 'game',
    debug: query.get('debug') === '1',
    actions: query.get('actions')?.split(',').filter(Boolean) ?? [],
  };
};
