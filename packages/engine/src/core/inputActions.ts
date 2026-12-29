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
}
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
  { action: 'ui.inventory-tab-items', description: 'Open / select Items tab', tab: 'items' },
  { action: 'ui.inventory-tab-skills', description: 'Open / select Skills tab', tab: 'skills' },
  { action: 'ui.inventory-tab-crafting', description: 'Open / select Crafting tab', tab: 'crafting' },
  { action: 'ui.inventory-tab-actions', description: 'Open / select Actions tab', tab: 'actions' },
] as const;
export const inventoryTabForAction = (action: string) =>
  INVENTORY_TAB_BINDINGS.find((binding) => binding.action === action)?.tab;

const inventoryGesture = (id: string, description: string, held: string): Action =>
  row(id, description, ['inventory'], 'tap-or-hold', {
    commands: [
      { id, kind: 'tap-or-hold' },
      { id: held, kind: 'hold' },
    ],
  });

export const INPUT_ACTIONS: readonly Action[] = [
  row('stance.ready', 'Hold to ready a firearm or enter en-garde', world, 'held-state', { device: 'pointer' }),
  row('aim.ads-toggle', 'Toggle sights while firearm is ready', world, 'press', { device: 'pointer' }),
  row('view.free-look', 'Free look', world, 'held-state'),
  row('movement.forward', 'Move forward', movingWhileReading, 'held-state'),
  row('movement.back', 'Move backward', movingWhileReading, 'held-state'),
  row('movement.left', 'Move left', movingWhileReading, 'held-state'),
  row('movement.right', 'Move right', movingWhileReading, 'held-state'),
  row('movement.sprint', 'Sprint; hold breath while aiming down sights', moving, 'held-state'),
  row('player.lean-left', 'Lean left', world, 'held-state'),
  row('player.lean-right', 'Lean right', world, 'held-state'),
  row('movement.walk-toggle', 'Walk / jog', moving),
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
    },
  ),
  row('player.throw', 'Tap to toggle throwing stance; hold to drop a held item', ['play'], 'tap-or-hold'),
  row('movement.jump', 'Jump', ['play', 'carrying', 'picking', 'build'], 'held-state'),
  row('carry.tip', 'Tip the carried piece over', ['carrying']),
  row('carry.turn', 'Turn the carried piece', ['carrying', 'picking']),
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
    },
  ),
  row('drive.throttle-up', 'Drive: raise the throttle setting', driving, 'held-state'),
  row('drive.throttle-down', 'Drive: lower the throttle setting', driving),
  row('drive.brake', 'Drive: brake', driving, 'held-state'),
  row('drive.steer-left', 'Drive: steer left', driving, 'held-state'),
  row('drive.steer-right', 'Drive: steer right', driving, 'held-state'),
  row('drive.handbrake', 'Drive: set or release the handbrake', driving),
  ...Array.from({ length: DRIVE_GEAR_KEYS }, (_, i) => row(`drive.gear.${i + 1}`, `Drive: gear ${i + 1}`, driving)),
  row('drive.gear-reverse', 'Drive: reverse gear', driving),
  row('drive.gear-neutral', 'Drive: neutral', driving),
  row('drive.range', 'Drive: change between high and low range', driving),
  row('drive.starter', 'Drive: hold to start or stop the engine', driving, 'held-state'),
  // Only the debug views cycle a car's camera, so a player run neither lists nor binds it. It takes no gate: pressing
  // the gate cancels the held pedal and steering keys, which a driver must keep while switching view.
  row('debug.drive-camera', 'Drive: cycle the camera view', inCar, 'press', { debug: true }),
  row('hand.use-off', 'Use off hand', world, 'tap-or-hold'),
  row('light.worn-toggle', 'Hold to switch worn lights on or off', world, 'hold'),
  row(
    'world.interact',
    'Tap to interact or pocket a ground item; hold to wield it or lift furniture. In a vehicle seat: tap the door, hold to get out, or hold on another seat to move there',
    [...world, ...inCar],
    'tap-or-hold',
  ),
  row('emote.menu', 'Hold to choose an emote; release to perform it', ['play', 'picking', 'noclip'], 'held-state'),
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
    },
  ),
  row('ui.inventory-toggle', 'Open / close inventory', intoInventory),
  ...INVENTORY_TAB_BINDINGS.map(({ action, description }) => row(action, description, intoInventory)),
  row('ui.main-menu-toggle', 'Main menu', entered, 'press', { text: true }),
  row('hud.toggle', 'Hold to hide or show the HUD', entered, 'hold', { holdMs: HUD_TOGGLE_HOLD_MS }),
  row('handling.stop', 'Stop handling or a long action', [...moving, 'inventory', 'interrupted']),
  row('craft.continue', 'Continue stopped crafting', ['play', 'carrying', 'picking']),
  row('compression.continue', 'Continue after an interruption', ['interrupted']),
  ...Array.from({ length: 5 }, (_, i) =>
    row(`quickbar.use.${i + 1}`, `Quickbar ${i + 1}: tap to take or put away; hold to use`, world, 'tap-or-hold'),
  ),
  ...Array.from({ length: 5 }, (_, i) => row(`quickbar.assign.${i + 1}`, `Assign quickbar ${i + 1}`, ['inventory'])),
  row('inventory.control-previous', 'Previous control', ['inventory'], 'press', { repeat: true }),
  row('inventory.control-next', 'Next control', ['inventory'], 'press', { repeat: true }),
  row('inventory.control-activate', 'Activate focused control', ['inventory']),
  row('inventory.previous', 'Select previous item', ['inventory'], 'press', { repeat: true }),
  row('inventory.next', 'Select next item', ['inventory'], 'press', { repeat: true }),
  row('inventory.search', 'Search next container', ['inventory']),
  inventoryGesture(
    'inventory.put-target',
    'Put selected item into the chosen container; hold to select or clear put-target',
    'inventory.select-target',
  ),
  inventoryGesture('inventory.find', 'Find; hold to clear it', 'inventory.clear-find'),
  inventoryGesture('inventory.hands', 'Wield selected item; hold to hold in offhand', 'inventory.offhand'),
  row('inventory.wear', 'Wear or remove', ['inventory']),
  row('inventory.drop', 'Drop selected item', ['inventory']),
  row('inventory.rotate', 'Rotate selected or dragged item', ['inventory']),
  row('inventory.best-pocket', 'Move to best pocket', ['inventory']),
  inventoryGesture('inventory.take', 'Take selected item; hold to take all like it', 'inventory.take-all-like'),
  row('inventory.activate', 'Activate selected item', ['inventory']),
  // Pressed over an item card it views that card; as a key it views the selected item.
  row('inventory.view-item', 'View an item in 3D', ['inventory'], 'press', { device: 'pointer', readsMouse: true }),
  row('reading.close', 'Put away reading', ['reading']),
  row('reading.line-up', 'Read previous line', ['reading'], 'press', { repeat: true }),
  row('reading.line-down', 'Read next line', ['reading'], 'press', { repeat: true }),
  row('reading.page-up', 'Read previous page', ['reading'], 'press', { repeat: true }),
  row('reading.page-down', 'Read next page', ['reading'], 'press', { repeat: true }),
  row('reading.first', 'Read from beginning', ['reading'], 'press', { repeat: true }),
  row('reading.last', 'Read to end', ['reading'], 'press', { repeat: true }),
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
  { id: 'hand.use-dominant', description: 'Use dominant hand; hold to fire automatically when ready' },
  { id: 'hand.off-instant', description: 'Instant off-hand use' },
  { id: 'pointer.look', description: 'Look' },
  { id: 'inventory.wield-or-pocket', description: 'Wield item if possible, otherwise stow in inventory (inventory)' },
] as const;

/** Where mouse buttons reach bindings: the pointer is locked and is not the menu cursor. */
export const LOCKED_POINTER_CONTEXTS: readonly InputContext[] = [...moving, ...inCar, 'interrupted'];
/** A mouse button the game works by itself, whatever is bound, so no other action may take it where it does. */
export interface FixedButton {
  readonly code: string;
  /** What it does by itself, in words that follow "already". */
  readonly does: string;
  readonly contexts: readonly InputContext[];
  /** The pointer action above that names this use, if one does. */
  readonly pointerAction?: (typeof POINTER_ACTIONS)[number]['id'];
  /** Actions built to give way to the fixed use. */
  readonly sharedWith?: readonly string[];
}
export const FIXED_BUTTONS: readonly FixedButton[] = [
  {
    code: 'Mouse0',
    does: 'uses the dominant hand and clicks and drags on screens',
    contexts: all,
    pointerAction: 'hand.use-dominant',
  },
  // A held throw or spell is dropped by it, and the two aiming actions then stay idle until it is released.
  {
    code: 'Mouse2',
    does: 'drops a held throw or spell',
    contexts: moving,
    sharedWith: ['stance.ready', 'aim.ads-toggle'],
  },
  { code: 'Mouse4', does: 'uses the off hand', contexts: LOCKED_POINTER_CONTEXTS, pointerAction: 'hand.off-instant' },
];
