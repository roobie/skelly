/** The rows of the controls page: what each action is called, its task, its gesture and the keys that reach it. */

import {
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
export const CONTROL_GROUPS = [
  'move',
  'use',
  'fight',
  'quickbar',
  'inventory',
  'drive',
  'read',
  'menus',
  'debug',
  'browser',
] as const;
export type ControlGroup = (typeof CONTROL_GROUPS)[number];

interface ActionText {
  readonly group: ControlGroup;
  readonly name: string;
  /** What a drawn key says, short enough to fit it. */
  readonly cap: string;
  /** How the key is worked, for a key that does more than act when pressed. */
  readonly gesture?: string;
}

const text = (group: ControlGroup, name: string, cap: string, gesture?: string): ActionText => ({
  group,
  name,
  cap,
  ...(gesture === undefined ? {} : { gesture }),
});

const numbered = (count: number, entry: (n: number) => readonly [string, ActionText]) =>
  Array.from({ length: count }, (_, index) => entry(index + 1));

/** Every action outside the development tools, by id; a development tool goes by its own description. */
export const ACTION_TEXT: Readonly<Record<string, ActionText>> = {
  'view.free-look': text('move', 'Free look', 'Free look', 'Hold'),
  'movement.forward': text('move', 'Move forward', 'Forward'),
  'movement.back': text('move', 'Move backward', 'Back'),
  'movement.left': text('move', 'Move left', 'Left'),
  'movement.right': text('move', 'Move right', 'Right'),
  'movement.sprint': text('move', 'Sprint / hold breath', 'Sprint', 'Hold'),
  'movement.walk-toggle': text('move', 'Walk / jog', 'Walk'),
  'movement.jump': text('move', 'Jump', 'Jump'),
  'player.lean-left': text('move', 'Lean left', 'Lean L', 'Hold'),
  'player.lean-right': text('move', 'Lean right', 'Lean R', 'Hold'),
  'player.crouch-toggle': text('move', 'Crouch / lie down', 'Crouch', 'Tap: crouch · Hold: lie down or rise'),
  'pointer.look': text('move', 'Look', 'Look'),
  'world.interact': text('use', 'Interact', 'Interact', 'Tap: use or pick up · Hold: wield, lift or more'),
  'hand.use-off': text('use', 'Use off hand', 'Off hand', 'Tap or hold'),
  'hand.off-instant': text('use', 'Instant off-hand use', 'Off hand'),
  'light.worn-toggle': text('use', 'Worn lights', 'Lamp', 'Hold: switch'),
  'carry.tip': text('use', 'Tip carried piece', 'Tip'),
  'carry.turn': text('use', 'Turn carried piece', 'Turn'),
  'emote.menu': text('use', 'Emotes', 'Emotes', 'Hold: choose · Release: perform'),
  'handling.stop': text('use', 'Stop handling or long action', 'Stop'),
  'craft.continue': text('use', 'Continue stopped crafting', 'Resume'),
  'compression.continue': text('use', 'Continue after interruption', 'Continue'),
  'stance.ready': text('fight', 'Ready / en-garde', 'Ready', 'Hold'),
  'aim.ads-toggle': text('fight', 'Aim down sights', 'Aim'),
  'player.throw': text('fight', 'Throw', 'Throw', 'Tap: throwing stance · Hold: drop'),
  'firearm.reload': text(
    'fight',
    'Reload, rack, remove',
    'Reload',
    'Hold: reload · Double press: rack · Tap, then hold: remove magazine',
  ),
  'hand.use-dominant': text('fight', 'Use dominant hand', 'Use', 'Hold: automatic fire'),
  ...Object.fromEntries(
    numbered(5, (n) => [
      `quickbar.use.${n}`,
      text('quickbar', `Quickbar ${n}`, `Slot ${n}`, 'Tap: take or put away · Hold: use'),
    ]),
  ),
  ...Object.fromEntries(
    numbered(5, (n) => [`quickbar.assign.${n}`, text('quickbar', `Assign quickbar ${n}`, `Set ${n}`)]),
  ),
  'ui.inventory-toggle': text('inventory', 'Inventory', 'Inventory'),
  'ui.inventory-tab-items': text('inventory', 'Items tab', 'Items'),
  'ui.inventory-tab-skills': text('inventory', 'Skills tab', 'Skills'),
  'ui.inventory-tab-crafting': text('inventory', 'Crafting tab', 'Craft'),
  'ui.inventory-tab-actions': text('inventory', 'Actions tab', 'Actions'),
  'inventory.control-previous': text('inventory', 'Previous control', 'Prev ctrl'),
  'inventory.control-next': text('inventory', 'Next control', 'Next ctrl'),
  'inventory.control-activate': text('inventory', 'Activate focused control', 'Press'),
  'inventory.previous': text('inventory', 'Select previous item', 'Prev item'),
  'inventory.next': text('inventory', 'Select next item', 'Next item'),
  'inventory.search': text('inventory', 'Search next container', 'Search'),
  'inventory.put-target': text('inventory', 'Put in container', 'Put', 'Tap: put · Hold: set put-target'),
  'inventory.find': text('inventory', 'Find', 'Find', 'Tap: find · Hold: clear'),
  'inventory.hands': text('inventory', 'Wield selected item', 'Wield', 'Tap: wield · Hold: off hand'),
  'inventory.wear': text('inventory', 'Wear or remove', 'Wear'),
  'inventory.drop': text('inventory', 'Drop item', 'Drop'),
  'inventory.rotate': text('inventory', 'Rotate item', 'Rotate'),
  'inventory.best-pocket': text('inventory', 'Move to best pocket', 'Pocket'),
  'inventory.take': text('inventory', 'Take item', 'Take', 'Tap: take · Hold: take all like it'),
  'inventory.activate': text('inventory', 'Activate item', 'Activate'),
  'inventory.view-item': text('inventory', 'View item in 3D', 'View'),
  'inventory.wield-or-pocket': text('inventory', 'Wield or stow item', 'Stow'),
  'drive.throttle': text('drive', 'Throttle', 'Throttle', 'Hold · Double press and hold: full'),
  'drive.throttle-up': text('drive', 'Raise throttle setting', 'Thr. up'),
  'drive.throttle-down': text('drive', 'Lower throttle setting', 'Thr. down'),
  'drive.brake': text('drive', 'Brake', 'Brake', 'Hold'),
  'drive.steer-left': text('drive', 'Steer left', 'Left', 'Hold'),
  'drive.steer-right': text('drive', 'Steer right', 'Right', 'Hold'),
  'drive.handbrake': text('drive', 'Handbrake', 'Hand brake'),
  ...Object.fromEntries(numbered(6, (n) => [`drive.gear.${n}`, text('drive', `Gear ${n}`, `Gear ${n}`)])),
  'drive.gear-reverse': text('drive', 'Reverse gear', 'Reverse'),
  'drive.gear-neutral': text('drive', 'Neutral', 'Neutral'),
  'drive.range': text('drive', 'High / low range', 'Range'),
  'drive.starter': text('drive', 'Engine', 'Engine', 'Hold: start or stop'),
  'reading.close': text('read', 'Put away reading', 'Close'),
  'reading.line-up': text('read', 'Previous line', 'Line up'),
  'reading.line-down': text('read', 'Next line', 'Line down'),
  'reading.page-up': text('read', 'Previous page', 'Page up'),
  'reading.page-down': text('read', 'Next page', 'Page down'),
  'reading.first': text('read', 'Read from beginning', 'Start'),
  'reading.last': text('read', 'Read to end', 'End'),
  'ui.main-menu-toggle': text('menus', 'Main menu', 'Menu'),
  'hud.toggle': text('menus', 'Show or hide HUD', 'HUD', 'Hold'),
};

export interface ControlRow extends ActionText {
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

const developmentText = ({ description }: Binding): ActionText => ({
  group: 'debug',
  name: description,
  cap: description,
});

const boundRow = (registry: BindingRegistry, binding: Binding, debugRun: boolean): ControlRow => ({
  ...(binding.debug || bindingIsDebugOnly(binding)
    ? developmentText(binding)
    : (ACTION_TEXT[binding.id] ?? developmentText(binding))),
  id: binding.id,
  detail: binding.description,
  editable: true,
  keys: registry
    .chords(binding.id)
    .map((chord, index) => sideLabel(chord, registry.alternativeLabel(binding.id, index))),
  contexts: contextsForRun(binding, debugRun),
});

export const controlRows = (registry: BindingRegistry, debugRun = false): ControlRow[] => [
  ...registry.bindings
    .filter((binding) => debugRun || !bindingIsDebugOnly(binding))
    .map((binding) => boundRow(registry, binding, debugRun)),
  ...POINTER_ACTIONS.map(
    (action): ControlRow => ({
      ...ACTION_TEXT[action.id]!,
      id: action.id,
      detail: action.description,
      editable: false,
      keys: [registry.label(action.id)],
      contexts: action.id === 'inventory.wield-or-pocket' ? ['inventory'] : ['play'],
    }),
  ),
  ...NATIVE_INPUTS.map(
    (native): ControlRow => ({
      group: 'browser',
      name: native.description,
      cap: 'Browser',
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

/** A refusal names actions by their rules; the page names them as its rows do. */
export const shortRefusal = (issue: string, rows: readonly ControlRow[]): string =>
  [...rows]
    .sort((a, b) => b.detail.length - a.detail.length)
    .reduce((said, row) => said.replaceAll(row.detail, row.name), issue);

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
