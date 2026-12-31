export const INPUT_CONTEXTS = {
  title: false,
  menu: false,
  inventory: false,
  reading: false,
  spawn: true,
  'debug-panel': true,
  'review-map': true,
  build: true,
  noclip: true,
  driving: false,
  seated: false,
  play: false,
  carrying: false,
  picking: false,
  interrupted: false,
} as const satisfies Record<string, boolean>;
export type InputContext = keyof typeof INPUT_CONTEXTS;
export const DEBUG_ONLY_CONTEXTS: ReadonlySet<InputContext> = new Set(
  (Object.keys(INPUT_CONTEXTS) as InputContext[]).filter((context) => INPUT_CONTEXTS[context]),
);
type PressKind = 'press' | 'held-state' | 'hold' | 'double-press' | 'tap-then-hold' | 'tap-or-hold';
export type Modifier = 'shift' | 'alt' | 'ctrl' | 'meta';
export interface Chord {
  readonly code: string;
  readonly modifier?: Modifier;
}
export interface Binding {
  readonly id: string;
  readonly device?: 'keyboard' | 'pointer';
  readonly description: string;
  readonly contexts: readonly InputContext[];
  readonly commands: readonly { readonly id: string; readonly kind: PressKind }[];
  readonly defaults: readonly Chord[];
  readonly gate?: string;
  readonly debug?: boolean;
  readonly repeat?: boolean;
  readonly text?: boolean;
  readonly plainKey?: boolean;
  readonly holdMs?: number;
  /** The action's own screen reads the mouse, so a button bound to it works under the menu pointer. */
  readonly readsMouse?: boolean;
  /** How the controls page lists it. A development tool has none and goes by its description. */
  readonly listing?: ActionListing;
}
/** The tasks a player's actions are listed under, in the order the controls page shows them. */
export const ACTION_GROUPS = ['move', 'use', 'fight', 'quickbar', 'inventory', 'drive', 'read', 'menus'] as const;
export interface ActionListing {
  readonly group: (typeof ACTION_GROUPS)[number];
  readonly name: string;
  /** What a drawn key says, short enough to fit it. */
  readonly cap: string;
  /** How the key is worked, for a key that does more than act when pressed. */
  readonly gesture?: string;
}
const listed = (group: ActionListing['group'], name: string, cap: string, gesture?: string) => ({
  listing: { group, name, cap, ...(gesture === undefined ? {} : { gesture }) },
});
export const bindingIsDebugOnly = (binding: Binding): boolean =>
  binding.debug === true || binding.contexts.every((context) => DEBUG_ONLY_CONTEXTS.has(context));
export const contextsForRun = (binding: Binding, debugRun: boolean): readonly InputContext[] =>
  debugRun ? binding.contexts : binding.contexts.filter((context) => !DEBUG_ONLY_CONTEXTS.has(context));
const world: readonly InputContext[] = ['play', 'carrying', 'picking', 'noclip'];
const driving: readonly InputContext[] = ['driving'];
/** A seat in a car: at the wheel, or in any other seat of it. */
const inCar: readonly InputContext[] = ['driving', 'seated'];
const moving: readonly InputContext[] = [...world, 'build'];
const movingWhileReading: readonly InputContext[] = [...moving, 'reading'];
const entered: readonly InputContext[] = [
  'menu',
  'inventory',
  'reading',
  'spawn',
  'debug-panel',
  ...moving,
  ...inCar,
  'interrupted',
];
/**
 * Where the gated debug tools that act on the avatar's own body and aim work: not in a car, where the bench's ungated
 * debug rows hold the same two chords, which the registry keeps from meaning two things.
 */
const enteredOnFoot: readonly InputContext[] = entered.filter((context) => !inCar.includes(context));
const all: readonly InputContext[] = ['title', ...entered];
/** The ways into the inventory, which stay live over a waiting interruption prompt; see `PROMPT_ADMITTED_COMMANDS`. */
const intoInventory: readonly InputContext[] = [...moving, 'inventory', 'interrupted'];
const HUD_TOGGLE_HOLD_MS = 1000;
type Action = Omit<Binding, 'defaults'>;
// biome-ignore lint/complexity/useMaxParams: compact declarations keep gesture metadata in one catalogue.
const row = (
  id: string,
  description: string,
  contexts: readonly InputContext[],
  kind: PressKind = 'press',
  extra: Partial<Action> = {},
): Action => ({
  id,
  description,
  contexts,
  commands: [{ id, kind }],
  ...extra,
});
const debugRow = (id: string, description: string, contexts: readonly InputContext[] = entered): Action =>
  row(id, description, contexts, 'press', { debug: true, gate: 'debug.gate' });
const DEBUG_SPAWN_ACTOR_PREFIX = 'debug.spawn-actor.';
/** The actor type a debug spawn action id names, if it is one. */
export const debugSpawnActorType = (id: string): string | undefined =>
  id.startsWith(DEBUG_SPAWN_ACTOR_PREFIX) && id.length > DEBUG_SPAWN_ACTOR_PREFIX.length
    ? id.slice(DEBUG_SPAWN_ACTOR_PREFIX.length)
    : undefined;
/** The debug row spawning one actor type. Actor types are content, so these rows are never in `INPUT_ACTIONS`. */
export const debugSpawnActorRow = (typeId: string, name: string): Action =>
  debugRow(`${DEBUG_SPAWN_ACTOR_PREFIX}${typeId}`, `Spawn ${name}`);
/**
 * Modal navigation of the review-map page, like the spawn menu's: no debug gate held, never reaches the game. A held
 * key repeats unless `repeat` is false, as for a seed step, where each press builds a new world and history entry.
 */
const mapRow = (id: string, description: string, repeat = true): Action =>
  row(id, description, ['review-map'], 'press', repeat ? { repeat } : {});
/** How many forward gears the driving keys reach; a box with fewer leaves the rest unused. */
export const DRIVE_GEAR_KEYS = 6;
export const INVENTORY_TAB_BINDINGS = [
  {
    action: 'ui.inventory-tab-items',
    description: 'Open / select Items tab',
    tab: 'items',
    name: 'Items tab',
    cap: 'Items',
  },
  {
    action: 'ui.inventory-tab-skills',
    description: 'Open / select Skills tab',
    tab: 'skills',
    name: 'Skills tab',
    cap: 'Skills',
  },
  {
    action: 'ui.inventory-tab-crafting',
    description: 'Open / select Crafting tab',
    tab: 'crafting',
    name: 'Crafting tab',
    cap: 'Craft',
  },
  {
    action: 'ui.inventory-tab-actions',
    description: 'Open / select Actions tab',
    tab: 'actions',
    name: 'Actions tab',
    cap: 'Actions',
  },
] as const;
export const inventoryTabForAction = (action: string) =>
  INVENTORY_TAB_BINDINGS.find((binding) => binding.action === action)?.tab;

const inventoryGesture = (id: string, description: string, held: string, extra: Partial<Action>): Action =>
  row(id, description, ['inventory'], 'tap-or-hold', {
    commands: [
      { id, kind: 'tap-or-hold' },
      { id: held, kind: 'hold' },
    ],
    ...extra,
  });

export const INPUT_ACTIONS: readonly Action[] = [
  row('stance.ready', 'Hold to ready a firearm or enter en-garde', world, 'held-state', {
    device: 'pointer',
    ...listed('fight', 'Ready / en-garde', 'Ready', 'Hold'),
  }),
  row('aim.ads-toggle', 'Toggle sights while firearm is ready', world, 'press', {
    device: 'pointer',
    ...listed('fight', 'Aim down sights', 'Aim'),
  }),
  row('view.free-look', 'Free look', world, 'held-state', listed('move', 'Free look', 'Free look', 'Hold')),
  row('movement.forward', 'Move forward', movingWhileReading, 'held-state', listed('move', 'Move forward', 'Forward')),
  row('movement.back', 'Move backward', movingWhileReading, 'held-state', listed('move', 'Move backward', 'Back')),
  row('movement.left', 'Move left', movingWhileReading, 'held-state', listed('move', 'Move left', 'Left')),
  row('movement.right', 'Move right', movingWhileReading, 'held-state', listed('move', 'Move right', 'Right')),
  row(
    'movement.sprint',
    'Sprint; hold breath while aiming down sights',
    moving,
    'held-state',
    listed('move', 'Sprint / hold breath', 'Sprint', 'Hold'),
  ),
  row('player.lean-left', 'Lean left', world, 'held-state', listed('move', 'Lean left', 'Lean L', 'Hold')),
  row('player.lean-right', 'Lean right', world, 'held-state', listed('move', 'Lean right', 'Lean R', 'Hold')),
  row('movement.walk-toggle', 'Walk / jog', moving, 'press', listed('move', 'Walk / jog', 'Walk')),
  row(
    'player.crouch-toggle',
    'Tap to toggle crouch; hold to lie down or rise to a crouch',
    ['play', 'carrying', 'picking', 'build'],
    'tap-or-hold',
    {
      commands: [
        { id: 'player.crouch-toggle', kind: 'tap-or-hold' },
        { id: 'player.prone-toggle', kind: 'hold' },
      ],
      ...listed('move', 'Crouch / lie down', 'Crouch', 'Tap: crouch · Hold: lie down or rise'),
    },
  ),
  row(
    'player.throw',
    'Tap to toggle throwing stance; hold to drop a held item',
    ['play'],
    'tap-or-hold',
    listed('fight', 'Throw', 'Throw', 'Tap: throwing stance · Hold: drop'),
  ),
  row(
    'movement.jump',
    'Jump / climb',
    ['play', 'carrying', 'picking', 'build'],
    'held-state',
    listed('move', 'Jump / climb', 'Jump', 'Tap: jump · Hold: climb'),
  ),
  row('carry.tip', 'Tip the carried piece over', ['carrying'], 'press', listed('use', 'Tip carried piece', 'Tip')),
  row(
    'carry.turn',
    'Turn the carried piece',
    ['carrying', 'picking'],
    'press',
    listed('use', 'Turn carried piece', 'Turn'),
  ),
  row('noclip.ascend', 'Ascend while flying', ['noclip'], 'held-state'),
  row('noclip.descend', 'Descend while flying', ['noclip'], 'held-state'),
  row(
    'drive.throttle',
    'Drive: hold to open the throttle to its setting; double-press and hold for full throttle',
    driving,
    'held-state',
    {
      commands: [
        { id: 'drive.throttle', kind: 'held-state' },
        { id: 'drive.throttle-full', kind: 'double-press' },
      ],
      ...listed('drive', 'Throttle', 'Throttle', 'Hold · Double press and hold: full'),
    },
  ),
  row(
    'drive.throttle-up',
    'Drive: raise the throttle setting',
    driving,
    'held-state',
    listed('drive', 'Raise throttle setting', 'Thr. up'),
  ),
  row(
    'drive.throttle-down',
    'Drive: lower the throttle setting',
    driving,
    'press',
    listed('drive', 'Lower throttle setting', 'Thr. down'),
  ),
  row('drive.brake', 'Drive: brake', driving, 'held-state', listed('drive', 'Brake', 'Brake', 'Hold')),
  row('drive.steer-left', 'Drive: steer left', driving, 'held-state', listed('drive', 'Steer left', 'Left', 'Hold')),
  row(
    'drive.steer-right',
    'Drive: steer right',
    driving,
    'held-state',
    listed('drive', 'Steer right', 'Right', 'Hold'),
  ),
  row(
    'drive.handbrake',
    'Drive: set or release the handbrake',
    driving,
    'press',
    listed('drive', 'Handbrake', 'Hand brake'),
  ),
  ...Array.from({ length: DRIVE_GEAR_KEYS }, (_, i) =>
    row(
      `drive.gear.${i + 1}`,
      `Drive: gear ${i + 1}`,
      driving,
      'press',
      listed('drive', `Gear ${i + 1}`, `Gear ${i + 1}`),
    ),
  ),
  row('drive.gear-reverse', 'Drive: reverse gear', driving, 'press', listed('drive', 'Reverse gear', 'Reverse')),
  row('drive.gear-neutral', 'Drive: neutral', driving, 'press', listed('drive', 'Neutral', 'Neutral')),
  row(
    'drive.range',
    'Drive: change between high and low range',
    driving,
    'press',
    listed('drive', 'High / low range', 'Range'),
  ),
  row(
    'drive.locks',
    'Drive: tap for the next differential lock, hold to release all',
    driving,
    'tap-or-hold',
    listed('drive', 'Differential locks', 'Locks', 'Tap: next; hold: release all'),
  ),
  row(
    'drive.starter',
    'Drive: hold to start or stop the engine',
    driving,
    'held-state',
    listed('drive', 'Engine', 'Engine', 'Hold: start or stop'),
  ),
  // Only the debug views cycle a car's camera, so a player run neither lists nor binds it. It takes no gate: pressing
  // the gate cancels the held pedal and steering keys, which a driver must keep while switching view.
  row('debug.drive-camera', 'Drive: cycle the camera view', inCar, 'press', { debug: true }),
  row('hand.use-off', 'Use off hand', world, 'tap-or-hold', listed('use', 'Use off hand', 'Off hand', 'Tap or hold')),
  row(
    'light.worn-toggle',
    'Hold to switch worn lights on or off',
    world,
    'hold',
    listed('use', 'Worn lights', 'Lamp', 'Hold: switch'),
  ),
  row(
    'world.interact',
    'Tap to interact or pocket a ground item; hold to wield it or lift furniture. In a vehicle seat: tap the door, hold to get out, or hold on another seat to move there',
    [...world, ...inCar],
    'tap-or-hold',
    listed('use', 'Interact', 'Interact', 'Tap: use or pick up · Hold: wield, lift or more'),
  ),
  row(
    'emote.menu',
    'Hold to choose an emote; release to perform it',
    ['play', 'picking', 'noclip'],
    'held-state',
    listed('use', 'Emotes', 'Emotes', 'Hold: choose · Release: perform'),
  ),
  row(
    'firearm.reload',
    'Hold to load or change to the fullest carried magazine; double-press to work the charging handle or rack; tap, then hold to remove the magazine; tap does nothing',
    ['play', 'picking', 'noclip'],
    'hold',
    {
      commands: [
        { id: 'firearm.load', kind: 'hold' },
        { id: 'firearm.rack', kind: 'double-press' },
        { id: 'firearm.remove', kind: 'tap-then-hold' },
      ],
      ...listed(
        'fight',
        'Reload, rack, remove',
        'Reload',
        'Hold: reload · Double press: rack · Tap, then hold: remove magazine',
      ),
    },
  ),
  row(
    'ui.inventory-toggle',
    'Open / close inventory',
    intoInventory,
    'press',
    listed('inventory', 'Inventory', 'Inventory'),
  ),
  ...INVENTORY_TAB_BINDINGS.map(({ action, description, name, cap }) =>
    row(action, description, intoInventory, 'press', listed('inventory', name, cap)),
  ),
  row('ui.main-menu-toggle', 'Main menu', entered, 'press', { text: true, ...listed('menus', 'Main menu', 'Menu') }),
  row('hud.toggle', 'Hold to hide or show the HUD', entered, 'hold', {
    holdMs: HUD_TOGGLE_HOLD_MS,
    ...listed('menus', 'Show or hide HUD', 'HUD', 'Hold'),
  }),
  row(
    'handling.stop',
    'Stop handling or a long action',
    [...moving, 'inventory', 'interrupted'],
    'press',
    listed('use', 'Stop handling or long action', 'Stop'),
  ),
  row(
    'craft.continue',
    'Continue stopped crafting',
    ['play', 'carrying', 'picking'],
    'press',
    listed('use', 'Continue stopped crafting', 'Resume'),
  ),
  row(
    'compression.continue',
    'Continue after an interruption',
    ['interrupted'],
    'press',
    listed('use', 'Continue after interruption', 'Continue'),
  ),
  ...Array.from({ length: 5 }, (_, i) =>
    row(
      `quickbar.use.${i + 1}`,
      `Quickbar ${i + 1}: tap to take or put away; hold to use`,
      world,
      'tap-or-hold',
      listed('quickbar', `Quickbar ${i + 1}`, `Slot ${i + 1}`, 'Tap: take or put away · Hold: use'),
    ),
  ),
  ...Array.from({ length: 5 }, (_, i) =>
    row(
      `quickbar.assign.${i + 1}`,
      `Assign quickbar ${i + 1}`,
      ['inventory'],
      'press',
      listed('quickbar', `Assign quickbar ${i + 1}`, `Set ${i + 1}`),
    ),
  ),
  row('inventory.control-previous', 'Previous control', ['inventory'], 'press', {
    repeat: true,
    ...listed('inventory', 'Previous control', 'Prev ctrl'),
  }),
  row('inventory.control-next', 'Next control', ['inventory'], 'press', {
    repeat: true,
    ...listed('inventory', 'Next control', 'Next ctrl'),
  }),
  row(
    'inventory.control-activate',
    'Activate focused control',
    ['inventory'],
    'press',
    listed('inventory', 'Activate focused control', 'Press'),
  ),
  row('inventory.previous', 'Select previous item', ['inventory'], 'press', {
    repeat: true,
    ...listed('inventory', 'Select previous item', 'Prev item'),
  }),
  row('inventory.next', 'Select next item', ['inventory'], 'press', {
    repeat: true,
    ...listed('inventory', 'Select next item', 'Next item'),
  }),
  row(
    'inventory.search',
    'Search next container',
    ['inventory'],
    'press',
    listed('inventory', 'Search next container', 'Search'),
  ),
  inventoryGesture(
    'inventory.put-target',
    'Put selected item into the chosen container; hold to select or clear put-target',
    'inventory.select-target',
    listed('inventory', 'Put in container', 'Put', 'Tap: put · Hold: set put-target'),
  ),
  inventoryGesture(
    'inventory.find',
    'Find; hold to clear it',
    'inventory.clear-find',
    listed('inventory', 'Find', 'Find', 'Tap: find · Hold: clear'),
  ),
  inventoryGesture(
    'inventory.hands',
    'Wield selected item; hold to hold in offhand',
    'inventory.offhand',
    listed('inventory', 'Wield selected item', 'Wield', 'Tap: wield · Hold: off hand'),
  ),
  row('inventory.wear', 'Wear or remove', ['inventory'], 'press', listed('inventory', 'Wear or remove', 'Wear')),
  row('inventory.drop', 'Drop selected item', ['inventory'], 'press', listed('inventory', 'Drop item', 'Drop')),
  row(
    'inventory.rotate',
    'Rotate selected or dragged item',
    ['inventory'],
    'press',
    listed('inventory', 'Rotate item', 'Rotate'),
  ),
  row(
    'inventory.best-pocket',
    'Move to best pocket',
    ['inventory'],
    'press',
    listed('inventory', 'Move to best pocket', 'Pocket'),
  ),
  inventoryGesture(
    'inventory.take',
    'Take selected item; hold to take all like it',
    'inventory.take-all-like',
    listed('inventory', 'Take item', 'Take', 'Tap: take · Hold: take all like it'),
  ),
  row(
    'inventory.activate',
    'Activate selected item',
    ['inventory'],
    'press',
    listed('inventory', 'Activate item', 'Activate'),
  ),
  // Pressed over an item card it views that card; as a key it views the selected item.
  row('inventory.view-item', 'View an item in 3D', ['inventory'], 'press', {
    device: 'pointer',
    readsMouse: true,
    ...listed('inventory', 'View item in 3D', 'View'),
  }),
  row('reading.close', 'Put away reading', ['reading'], 'press', listed('read', 'Put away reading', 'Close')),
  row('reading.line-up', 'Read previous line', ['reading'], 'press', {
    repeat: true,
    ...listed('read', 'Previous line', 'Line up'),
  }),
  row('reading.line-down', 'Read next line', ['reading'], 'press', {
    repeat: true,
    ...listed('read', 'Next line', 'Line down'),
  }),
  row('reading.page-up', 'Read previous page', ['reading'], 'press', {
    repeat: true,
    ...listed('read', 'Previous page', 'Page up'),
  }),
  row('reading.page-down', 'Read next page', ['reading'], 'press', {
    repeat: true,
    ...listed('read', 'Next page', 'Page down'),
  }),
  row('reading.first', 'Read from beginning', ['reading'], 'press', {
    repeat: true,
    ...listed('read', 'Read from beginning', 'Start'),
  }),
  row('reading.last', 'Read to end', ['reading'], 'press', { repeat: true, ...listed('read', 'Read to end', 'End') }),
  row('spawn.previous', 'Select previous spawn item', ['spawn'], 'press', { repeat: true, text: true }),
  row('spawn.next', 'Select next spawn item', ['spawn'], 'press', { repeat: true, text: true }),
  row('spawn.dismiss', 'Close spawn menu', ['spawn'], 'press', { text: true }),
  row('spawn.confirm', 'Spawn selected item', ['spawn'], 'press', { debug: true, text: true }),
  row('debug.gate', 'Hold for debug commands', [...all, 'review-map'], 'held-state', { debug: true, text: true }),
  debugRow('debug.panel-toggle', 'Debug panel', all),
  debugRow('debug.input-replay-export', 'Export input replay'),
  debugRow('debug.input-replay-restart', 'Restart input recording'),
  debugRow('debug.play-perf-record', 'Start or stop recording play frame timings'),
  debugRow('debug.input-replay-import', 'Import input replay'),
  debugRow('debug.performance-toggle', 'Performance overlay', all),
  debugRow('debug.interaction-ray-toggle', 'Interaction ray', all),
  debugRow('debug.shadow-redraws-toggle', 'Shadow redraws', all),
  debugRow('debug.shadow-phase-cycle', 'Shadow redraw phase', all),
  debugRow('debug.build-toggle', 'Build tools'),
  debugRow('debug.build-damage', 'Damage target block', ['build']),
  debugRow('debug.build-ignite', 'Ignite target block', ['build']),
  debugRow('debug.build-destroy', 'Destroy target block with floor loss', ['build']),
  debugRow('debug.take-apart-target', 'Take apart target piece'),
  debugRow('debug.repair-cell', 'Repair target damaged block', ['build']),
  debugRow('debug.take-apart-cell', 'Take apart target rubble', ['build']),
  debugRow('debug.impact-laser', 'Impact laser', enteredOnFoot),
  debugRow('debug.spawn-menu-toggle', 'Spawn item menu'),
  debugRow('debug.god-toggle', 'God mode'),
  debugRow('debug.noclip-toggle', 'Noclip'),
  debugRow('debug.spectator-camera-toggle', 'Spectator camera'),
  debugRow('debug.spectator-teleport', 'Teleport avatar to spectator camera'),
  debugRow('debug.third-person-toggle', 'Third-person avatar view'),
  debugRow('debug.gun-pose-relaxed', 'Relaxed gun pose'),
  debugRow('debug.gun-pose-hip', 'Hip-aim gun pose'),
  debugRow('debug.gun-pose-ads', 'ADS gun pose'),
  debugRow('debug.mannequin-previous', 'Mannequin pose −'),
  debugRow('debug.mannequin-next', 'Mannequin pose +'),
  debugRow('debug.mannequin-place', 'Place mannequin here'),
  debugRow('debug.vehicle-wireframe', 'Show or hide the vehicle collision wireframe'),
  debugRow('debug.perception-labels-toggle', 'Perception labels'),
  debugRow('debug.test-noise', 'Test noise'),
  debugRow('debug.compression-test', 'Compression test', enteredOnFoot),
  debugRow('debug.interruption-test', 'Emit interruption'),
  debugRow('debug.hurt', 'Take damage'),
  debugRow('debug.spawn-actors', 'Spawn actors'),
  debugRow('debug.melee-aim-toggle', 'Melee aim boxes'),
  debugRow('debug.freeze-actors', 'Freeze actors'),
  debugRow('debug.review-map-toggle', 'Review map', ['play', 'carrying', 'picking', 'noclip', 'review-map']),
  mapRow('debug.map-slice-down', 'Review map: cut lower'),
  mapRow('debug.map-slice-up', 'Review map: cut higher'),
  mapRow('debug.map-slice-surface', 'Review map: back to the surface'),
  mapRow('debug.map-seed-previous', 'Review map: previous seed', false),
  mapRow('debug.map-seed-next', 'Review map: next seed', false),
  debugRow('debug.freeze-game', 'Freeze game'),
  debugRow('debug.tone-cycle', 'Tone mapping'),
  debugRow('debug.exposure-decrease', 'Exposure −'),
  debugRow('debug.exposure-increase', 'Exposure +'),
  debugRow('debug.linear-colours-toggle', 'sRGB block colours'),
  debugRow('debug.patterns-toggle', 'Surface patterns'),
  debugRow('debug.ramps-toggle', 'Ramp slopes'),
  debugRow('debug.ambient-occlusion-toggle', 'Wide ambient occlusion'),
  debugRow('debug.post-toggle', 'Mood post-processing'),
  debugRow('debug.bloom-toggle', 'Bloom'),
  debugRow('debug.bloom-clip-decrease', 'Bloom clip −'),
  debugRow('debug.bloom-clip-increase', 'Bloom clip +'),
  debugRow('debug.torch-decrease', 'Flashlight strength −'),
  debugRow('debug.torch-increase', 'Flashlight strength +'),
  debugRow('debug.film-toggle', 'Film'),
  debugRow('debug.capsule-fixture-toggle', 'Fixture capsule shadows'),
  debugRow('debug.fixture-shadow-measure', 'Measure ceiling-lamp capsules (JSON)'),
  debugRow('debug.sun-shadow-toggle', 'Sun shadows'),
  debugRow('debug.torch-shadow-toggle', 'Flashlight shadows'),
  debugRow('debug.shadow-distance-cycle', 'Sun shadow distance'),
  debugRow('debug.crack-check-toggle', 'Crack check'),
  debugRow('debug.hot-pixel-check-toggle', 'Hot pixel check'),
  debugRow('debug.fog-decrease', 'Fogginess −'),
  debugRow('debug.fog-increase', 'Fogginess +'),
  debugRow('debug.grade-decrease', 'Grade −'),
  debugRow('debug.grade-increase', 'Grade +'),
  debugRow('debug.skip-long', 'Skip to preceding hour tomorrow'),
  debugRow('debug.skip-hour', 'Skip one hour'),
  ...Array.from({ length: 9 }, (_, i) =>
    debugRow(`debug.build-slot.${i + 1}`, `Select build slot ${i + 1}`, ['build']),
  ),
];
/**
 * Commands admitted while an interruption prompt waits: the rows bound `intoInventory`, so a key the prompt's context
 * delivers is also one its admission lets through. What stopped the action is often answered from the inventory, and
 * every way into it works alike. The prompt's own Continue and Stop are handled before admission.
 */
export const PROMPT_ADMITTED_COMMANDS: ReadonlySet<string> = new Set(
  INPUT_ACTIONS.filter(({ contexts }) => contexts === intoInventory).flatMap(({ commands }) =>
    commands.map(({ id }) => id),
  ),
);

export const POINTER_ACTIONS = [
  {
    id: 'hand.use-dominant',
    description: 'Use dominant hand; hold to fire automatically when ready',
    contexts: ['play'],
    listing: { group: 'fight', name: 'Use dominant hand', cap: 'Use', gesture: 'Hold: automatic fire' },
  },
  {
    id: 'hand.off-instant',
    description: 'Instant off-hand use',
    contexts: ['play'],
    listing: { group: 'use', name: 'Instant off-hand use', cap: 'Off hand' },
  },
  {
    id: 'pointer.look',
    description: 'Look',
    contexts: ['play'],
    listing: { group: 'move', name: 'Look', cap: 'Look' },
  },
  {
    id: 'inventory.wield-or-pocket',
    description: 'Wield item if possible, otherwise stow in inventory (inventory)',
    contexts: ['inventory'],
    listing: { group: 'inventory', name: 'Wield or stow item', cap: 'Stow' },
  },
] as const satisfies readonly {
  id: string;
  description: string;
  contexts: readonly InputContext[];
  listing: ActionListing;
}[];

/** Where mouse buttons reach bindings: the pointer is locked and is not the menu cursor. */
export const LOCKED_POINTER_CONTEXTS: readonly InputContext[] = [...moving, ...inCar, 'interrupted'];
/** A mouse button the game works by itself, whatever is bound, so no other action may take it where it does. */
export interface FixedButton {
  /** The controls page words each button's use from content, so a new code here needs words there. */
  readonly code: 'Mouse0' | 'Mouse2' | 'Mouse4';
  readonly contexts: readonly InputContext[];
  /** The pointer action above that names this use, if one does. */
  readonly pointerAction?: (typeof POINTER_ACTIONS)[number]['id'];
  /** Actions built to give way to the fixed use. */
  readonly sharedWith?: readonly string[];
}
export const FIXED_BUTTONS: readonly FixedButton[] = [
  // Uses the dominant hand, and clicks and drags on screens.
  { code: 'Mouse0', contexts: all, pointerAction: 'hand.use-dominant' },
  // A held throw or spell is dropped by it, and the two aiming actions then stay idle until it is released.
  { code: 'Mouse2', contexts: moving, sharedWith: ['stance.ready', 'aim.ads-toggle'] },
  { code: 'Mouse4', contexts: LOCKED_POINTER_CONTEXTS, pointerAction: 'hand.off-instant' },
];
