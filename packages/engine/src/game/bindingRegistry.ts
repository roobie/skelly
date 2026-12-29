// biome-ignore-all lint/style/useNamingConvention: DOM code names retain their exact platform spelling.

import {
  type Binding,
  bindingIsDebugOnly,
  type Chord,
  debugSpawnActorRow,
  debugSpawnActorType,
  FIXED_BUTTONS,
  INPUT_ACTIONS,
  LOCKED_POINTER_CONTEXTS,
  type Modifier,
} from '../core/inputActions.ts';

// The keyboard exists before content loads, so a keyed spawn row holds its bare id until `setSpawnActorNames`.
const keyedSpawnRows = (defaults: ReadonlyMap<string, readonly Chord[]>): readonly Binding[] =>
  [...defaults].flatMap(([id, keys]) => {
    const typeId = debugSpawnActorType(id);
    return typeId === undefined ? [] : [{ ...debugSpawnActorRow(typeId, typeId), defaults: keys }];
  });
const withDefaults = (defaults: ReadonlyMap<string, readonly Chord[]>): readonly Binding[] => [
  ...INPUT_ACTIONS.map((action) => ({ ...action, defaults: defaults.get(action.id) ?? [] })),
  ...keyedSpawnRows(defaults),
];
/** A controls file: each action's default keys. */
export interface ControlsFile {
  readonly controls: readonly { readonly id: string; readonly keys: readonly Chord[] }[];
}
/** Every action, with its default keys from the product's controls file. */
export const bindingsFromControls = ({ controls }: ControlsFile): readonly Binding[] =>
  withDefaults(new Map(controls.map(({ id, keys }) => [id, keys])));
export const NATIVE_INPUTS = [
  { code: 'Escape', description: 'Release pointer lock / cancel binding capture' },
  { code: 'F10', description: 'Browser menu bar' },
  { code: 'F5', description: 'Browser reload' },
  { code: 'F11', description: 'Browser fullscreen' },
  { code: 'F12', description: 'Browser developer tools' },
] as const;
export const NATIVE_EDITING =
  'Text entry, composition, selection, clipboard, focus traversal and ordinary form activation use native browser controls. Ctrl/Cmd/Meta and Alt shortcuts are fixed, not game bindings; during play the game cancels them where the browser allows.';
export const REFUSED_MODIFIERS: readonly Modifier[] = ['ctrl', 'meta', 'alt'];
const modifierName: Readonly<Record<Modifier, string>> = { ctrl: 'Ctrl', meta: 'Cmd/Meta', alt: 'Alt', shift: 'Shift' };
const modifierRefusal = (modifier: Modifier): string =>
  `${modifierName[modifier]} is browser-owned, not a game binding`;
export const modifierCodes: Readonly<Record<string, Modifier>> = {
  ShiftLeft: 'shift',
  ShiftRight: 'shift',
  AltLeft: 'alt',
  AltRight: 'alt',
  ControlLeft: 'ctrl',
  ControlRight: 'ctrl',
  MetaLeft: 'meta',
  MetaRight: 'meta',
};
export const modifiers: readonly Modifier[] = ['shift', 'alt', 'ctrl', 'meta'];
export const chordModifierIssue = (code: string, active: readonly Modifier[]): string | undefined => {
  const refused = REFUSED_MODIFIERS.find(
    (modifier) => active.includes(modifier) || (modifier !== 'alt' && modifierCodes[code] === modifier),
  );
  return refused === undefined ? undefined : modifierRefusal(refused);
};
const otherCodes = new Set([
  'Space',
  'Tab',
  'Enter',
  'Backspace',
  'Minus',
  'Equal',
  'BracketLeft',
  'BracketRight',
  'Backslash',
  'Semicolon',
  'Quote',
  'Backquote',
  'IntlBackslash',
  'Comma',
  'Period',
  'Slash',
  'CapsLock',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Insert',
  'Delete',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Pause',
  'PrintScreen',
  'NumLock',
  'NumpadAdd',
  'NumpadSubtract',
  'NumpadMultiply',
  'NumpadDivide',
  'NumpadDecimal',
  'NumpadEnter',
  ...Object.keys(modifierCodes),
  ...NATIVE_INPUTS.map(({ code }) => code),
]);
const physicalPattern = /^(?:Key[A-Z]|Digit[0-9]|Numpad[0-9]|F(?:[1-9]|1[0-9]|2[0-4]))$/;
const pointerPattern = /^Mouse[0-4]$/;
const physicalCode = (code: string): boolean =>
  physicalPattern.test(code) || otherCodes.has(code) || pointerPattern.test(code);
export const chordIssue = (chord: Chord): string | undefined => {
  if (!physicalCode(chord.code)) {
    return 'Unknown physical key';
  }
  const native = NATIVE_INPUTS.find(({ code }) => code === chord.code);
  if (native) {
    return native.description;
  }
  const modifierIssue = chordModifierIssue(chord.code, chord.modifier ? [chord.modifier] : []);
  if (modifierIssue) {
    return modifierIssue;
  }
  if (chord.modifier && !modifiers.includes(chord.modifier)) {
    return 'Unknown modifier';
  }
  if (chord.modifier && modifierCodes[chord.code]) {
    return 'A modifier cannot modify itself';
  }
  return undefined;
};
export type BindingMap = ReadonlyMap<string, readonly Chord[]>;
const chordsFor = (binding: Binding, overrides: BindingMap): readonly Chord[] =>
  overrides.get(binding.id) ?? binding.defaults;
const sameChord = (a: Chord, b: Chord): boolean => a.code === b.code && a.modifier === b.modifier;
export const isHeld = (binding: Binding): boolean => binding.commands.some(({ kind }) => kind !== 'press');
/** Whether how long the key stays down picks what the action does, so a tap and a hold of it differ. */
export const isTimed = ({ commands }: Pick<Binding, 'commands'>): boolean =>
  commands.some(({ kind }) => kind !== 'press' && kind !== 'held-state');
/** Why a mouse button cannot be `a`'s: it would fire beside a fixed use, or never fire at all. */
const mouseIssue = (a: Binding, { code }: Chord): string | undefined => {
  if (!pointerPattern.test(code)) {
    return undefined;
  }
  const fixed = FIXED_BUTTONS.find(
    (button) =>
      button.code === code &&
      !button.sharedWith?.includes(a.id) &&
      a.contexts.some((context) => button.contexts.includes(context)),
  );
  if (fixed) {
    return `${a.description}: ${codeLabel(code)} already ${fixed.does}`;
  }
  if (!(a.readsMouse || a.contexts.some((context) => LOCKED_POINTER_CONTEXTS.includes(context)))) {
    return `${a.description}: works only on screens, where the mouse moves the cursor`;
  }
  return undefined;
};
const ownBindingIssue = (a: Binding, bindings: readonly Binding[], overrides: BindingMap): string | undefined => {
  const ac = chordsFor(a, overrides);
  const unusable = ac.map((chord) => mouseIssue(a, chord)).find(Boolean);
  if (unusable) {
    return unusable;
  }
  if (a.plainKey && ac.some((chord) => chord.modifier || modifierCodes[chord.code])) {
    return `${a.description}: requires an unmodified, non-modifier key`;
  }
  if (ac.some((c, n) => ac.slice(n + 1).some((other) => sameChord(c, other)))) {
    return `${a.description}: duplicate alternative`;
  }
  if (a.gate) {
    const gate = bindings.find(({ id }) => id === a.gate);
    if (!gate) {
      return `${a.description}: missing gate`;
    }
    if (ac.some((c) => chordsFor(gate, overrides).some((g) => g.code === c.code))) {
      return `${a.description}: cannot share its gate key`;
    }
  }
  return undefined;
};
const gateKeyOverlap = (a: Binding, b: Binding): boolean =>
  a.id === b.gate || b.id === a.gate || a.id === 'debug.gate' || b.id === 'debug.gate';
const pairBindingIssue = (a: Binding, b: Binding, overrides: BindingMap): string | undefined => {
  const contexts = a.contexts.filter((context) => b.contexts.includes(context));
  if (contexts.length === 0) {
    return;
  }
  const gateKeyConflict = gateKeyOverlap(a, b);
  const ungatedDebugOverlap = (a.debug && !a.gate) || (b.debug && !b.gate);
  if (a.gate !== b.gate && !gateKeyConflict && !ungatedDebugOverlap) {
    return;
  }
  const overlap = chordsFor(a, overrides).some((x) =>
    chordsFor(b, overrides).some(
      (y) =>
        sameChord(x, y) ||
        (gateKeyConflict && x.code === y.code) ||
        (isHeld(a) && modifierCodes[x.code] === y.modifier && y.modifier !== undefined) ||
        (isHeld(b) && modifierCodes[y.code] === x.modifier && x.modifier !== undefined),
    ),
  );
  return overlap ? `${a.description} conflicts with ${b.description}` : undefined;
};
interface Clash {
  readonly issue: string;
  /** The actions whose keys make it, in catalogue order. */
  readonly ids: readonly string[];
}
const findClash = (bindings: readonly Binding[], overrides: BindingMap, debugRun: boolean): Clash | undefined => {
  for (let i = 0; i < bindings.length; i++) {
    const a = bindings[i]!;
    if (!debugRun && bindingIsDebugOnly(a)) {
      continue;
    }
    const issue = ownBindingIssue(a, bindings, overrides);
    if (issue) {
      return { issue, ids: a.gate ? [a.gate, a.id] : [a.id] };
    }
    for (const b of bindings.slice(i + 1)) {
      if (!debugRun && bindingIsDebugOnly(b)) {
        continue;
      }
      const conflict = pairBindingIssue(a, b, overrides);
      if (conflict) {
        return { issue: conflict, ids: [a.id, b.id] };
      }
    }
  }
  return undefined;
};
export const bindingConflict = (
  bindings: readonly Binding[],
  overrides: BindingMap,
  debugRun = true,
): string | undefined => findClash(bindings, overrides, debugRun)?.issue;
const ACTION_IDS: ReadonlySet<string> = new Set(INPUT_ACTIONS.map(({ id }) => id));
const defaultChordIssue = (chord: Chord): string | undefined =>
  chordIssue(chord) ??
  (chord.modifier === 'ctrl' || modifierCodes[chord.code] === 'ctrl' ? modifierRefusal('ctrl') : undefined);
/** `actors` are the loaded actor types, which a debug spawn row must name. */
export const controlRowIssue = (
  id: string,
  keys: readonly Chord[],
  actors: ReadonlyMap<string, unknown>,
): string | undefined => {
  const spawned = debugSpawnActorType(id);
  if (spawned === undefined ? !ACTION_IDS.has(id) : !actors.has(spawned)) {
    return `unknown action ${id}`;
  }
  for (const chord of keys) {
    const issue = defaultChordIssue(chord);
    if (issue) {
      return `${chord.modifier ? `${chord.modifier}+` : ''}${chord.code}: ${issue}`;
    }
  }
  return undefined;
};
/** Issues of a whole default-key set: actions left without a key, and key conflicts through `bindingConflict`. */
export const defaultKeySetIssues = (defaults: BindingMap): string[] => {
  const issues = INPUT_ACTIONS.filter(({ id }) => !defaults.get(id)?.length).map(
    ({ id }) => `action ${id} has no default key`,
  );
  const conflict = bindingConflict(withDefaults(defaults), new Map());
  return conflict ? [...issues, conflict] : issues;
};
/** Where the player's rebindings are stored. */
export const BINDINGS_STORAGE_KEY = 'skelly.input-bindings';
const NOT_STORED = 'The browser could not store the change';
const NOT_READ = 'The stored keys could not be read, so nothing was changed';
type StoredRead = { readonly value: unknown } | { readonly failed: 'blocked' | 'corrupt' };
export interface PreferenceStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}
export type KeyboardLayoutSource = () => Promise<ReadonlyMap<string, string>> | undefined;
const parseChords = (value: unknown, count: number): readonly Chord[] | undefined => {
  if (!Array.isArray(value) || value.length !== count) {
    return;
  }
  const result: Chord[] = [];
  for (const candidate of value) {
    if (
      !candidate ||
      typeof candidate !== 'object' ||
      Array.isArray(candidate) ||
      typeof candidate.code !== 'string' ||
      Object.keys(candidate).some((key) => key !== 'code' && key !== 'modifier')
    ) {
      return;
    }
    if (candidate.modifier !== undefined && !modifiers.includes(candidate.modifier)) {
      return;
    }
    const chord: Chord = { code: candidate.code, ...(candidate.modifier ? { modifier: candidate.modifier } : {}) };
    if (chordIssue(chord)) {
      return;
    }
    result.push(chord);
  }
  return result;
};
const punctuation: Readonly<Record<string, string>> = {
  Equal: '=',
  Minus: '−',
  Backquote: '`',
  Quote: "'",
  Slash: '/',
  Backslash: '\\',
  // Without a layout map the ISO key beside left Shift shows its usual European glyph.
  IntlBackslash: '<',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Comma: ',',
  Period: '.',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};
const codeLabel = (code: string, layout?: ReadonlyMap<string, string>): string => {
  const mouseLabels: Readonly<Record<string, string>> = {
    Mouse0: 'Left mouse',
    Mouse1: 'Middle mouse',
    Mouse2: 'Right mouse',
    Mouse3: 'Mouse 4',
    Mouse4: 'Mouse 5',
  };
  const label = layout?.get(code) || punctuation[code] || mouseLabels[code];
  if (label) {
    return label;
  }
  if (code.startsWith('Key')) {
    return code.slice(3);
  }
  if (code.startsWith('Digit')) {
    return code.slice(5);
  }
  if (code.startsWith('Shift')) {
    return 'Shift';
  }
  if (code.startsWith('Alt')) {
    return 'Alt';
  }
  return code;
};
const preferenceObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);
interface Accepted {
  readonly accepted: Map<string, readonly Chord[]>;
  readonly refused: readonly { readonly id: string; readonly chords: readonly Chord[]; readonly issue: string }[];
}
/**
 * Which stored overrides can stand together. They are taken whole, since two actions that traded keys conflict one
 * at a time but not together, and only a row that is part of a clash is dropped from the set.
 */
const acceptOverrides = (bindings: readonly Binding[], wanted: BindingMap, debugRun: boolean): Accepted => {
  const accepted = new Map(wanted);
  const refused: Accepted['refused'][number][] = [];
  for (let clash = findClash(bindings, accepted, debugRun); clash; clash = findClash(bindings, accepted, debugRun)) {
    // The later of the clash's rows that the player changed; defaults alone clashing is not theirs to repair.
    const id = clash.ids.findLast((candidate) => accepted.has(candidate));
    if (id === undefined) {
      break;
    }
    refused.push({ id, chords: accepted.get(id)!, issue: clash.issue });
    accepted.delete(id);
  }
  return { accepted, refused };
};
export class BindingRegistry {
  private rows: readonly Binding[];
  readonly diagnostics: string[] = [];
  revision = 0;
  private overrides = new Map<string, readonly Chord[]>();
  private readonly suspended = new Map<string, readonly Chord[]>();
  private readonly listeners = new Set<(bindingsChanged: boolean) => void>();
  private layout: ReadonlyMap<string, string> | undefined;
  private pointerLabels: Readonly<Record<string, string>> = {};
  private readonly storage: PreferenceStorage | undefined;
  private readonly keyboardLayout: KeyboardLayoutSource;
  private debugRun = false;
  constructor(
    bindings: readonly Binding[],
    storage?: PreferenceStorage,
    keyboardLayout: KeyboardLayoutSource = () => undefined,
  ) {
    this.rows = bindings;
    this.storage = storage;
    this.keyboardLayout = keyboardLayout;
    this.load(this.readStored());
  }
  /** Takes in the stored preferences again, as after another tab changed or reset them. */
  reload(): void {
    this.takeIn(this.readStored());
  }
  private takeIn(read: StoredRead): void {
    const effective = () => JSON.stringify(this.bindings.map(({ id }) => this.chords(id)));
    const before = effective();
    this.load(read);
    // Held input is cancelled only for a change of keys: a rewrite of the same ones must not drop it.
    this.changed(effective() !== before);
  }
  private readStored(): StoredRead {
    let text: string | null;
    try {
      text = this.storage?.getItem(BINDINGS_STORAGE_KEY) ?? null;
    } catch {
      return { failed: 'blocked' };
    }
    try {
      return { value: JSON.parse(text ?? 'null') };
    } catch {
      return { failed: 'corrupt' };
    }
  }
  private load(read: StoredRead): void {
    this.diagnostics.length = 0;
    if ('failed' in read) {
      this.diagnostics.push('Keyboard preferences could not be read');
    }
    const stored = 'value' in read ? read.value : undefined;
    const parsed = new Map<string, readonly Chord[]>();
    if (preferenceObject(stored)) {
      for (const binding of this.bindings) {
        if (!Object.hasOwn(stored, binding.id)) {
          continue;
        }
        const chords = parseChords(stored[binding.id], binding.defaults.length);
        if (chords) {
          parsed.set(binding.id, chords);
        } else {
          this.diagnostics.push(`${binding.description}: invalid stored binding`);
        }
      }
    }
    const { accepted, refused } = acceptOverrides(this.bindings, parsed, false);
    this.overrides = accepted;
    this.suspended.clear();
    this.diagnostics.push(...refused.map(({ issue }) => issue));
    if (this.debugRun) {
      this.suspendDebugClashes();
    }
  }
  /** Sets aside, but keeps stored, the overrides that conflict once the debug controls are live. */
  private suspendDebugClashes(): void {
    const { accepted, refused } = acceptOverrides(this.bindings, this.overrides, true);
    this.overrides = accepted;
    for (const { id, chords, issue } of refused) {
      this.diagnostics.push(issue);
      this.suspended.set(id, chords);
    }
  }
  get bindings(): readonly Binding[] {
    return this.rows;
  }
  /** Describes each keyed debug spawn row by its actor's content name, once content has loaded. */
  setSpawnActorNames(actors: Iterable<{ readonly id: string; readonly name: string }>): void {
    const named = new Map(
      Array.from(actors, ({ id, name }) => {
        const row = debugSpawnActorRow(id, name);
        return [row.id, row.description] as const;
      }),
    );
    this.rows = this.rows.map((binding) => {
      const description = named.get(binding.id);
      return description === undefined ? binding : { ...binding, description };
    });
    this.changed(false);
  }
  setDebugRun(): void {
    if (this.debugRun) {
      return;
    }
    this.debugRun = true;
    this.suspendDebugClashes();
    this.changed(true);
  }
  chords(id: string): readonly Chord[] {
    const binding = this.binding(id);
    return binding ? chordsFor(binding, this.overrides) : [];
  }
  binding(id: string): Binding | undefined {
    return this.bindings.find((binding) => binding.id === id || binding.commands.some((command) => command.id === id));
  }
  label(id: string): string {
    const binding = this.binding(id);
    if (!binding) {
      return this.pointerLabels[id] ?? id;
    }
    return [...new Set(this.chords(binding.id).map((_, index) => this.alternativeLabel(binding.id, index)))].join(
      ' / ',
    );
  }
  /** What a physical key is called on this keyboard. */
  keyLabel(code: string): string {
    return codeLabel(code, this.layout);
  }
  alternativeLabel(id: string, index: number): string {
    const binding = this.binding(id);
    const chord = this.chords(id)[index];
    if (!(binding && chord)) {
      return id;
    }
    const prefix = binding.gate ? `${this.label(binding.gate)} + ` : '';
    return `${prefix}${chord.modifier ? `${modifierName[chord.modifier]} + ` : ''}${codeLabel(chord.code, this.layout)}`;
  }
  /**
   * Sets one alternative and leaves the others as stored. Another page may have written since this one last heard
   * of it, so a change goes onto what is stored now, never onto the caller's copy.
   */
  rebindAlternative(id: string, index: number, chord: Chord, debugRun = true): string | undefined {
    const stale = this.takeInStored();
    if (stale) {
      return stale;
    }
    return this.put(id, this.chords(id).with(index, chord), debugRun);
  }
  rebind(id: string, chords: readonly Chord[], debugRun = true): string | undefined {
    return this.takeInStored() ?? this.put(id, chords, debugRun);
  }
  /** Returns why the store cannot be built on; without a store, memory is all there is. */
  private takeInStored(): string | undefined {
    if (!this.storage) {
      return undefined;
    }
    const read = this.readStored();
    if ('failed' in read) {
      return NOT_READ;
    }
    this.takeIn(read);
    return undefined;
  }
  private put(id: string, chords: readonly Chord[], debugRun: boolean): string | undefined {
    const binding = this.binding(id);
    if (!binding) {
      return 'Unknown action';
    }
    const issue = chords.map(chordIssue).find(Boolean);
    if (issue) {
      return issue;
    }
    if (!parseChords(chords, binding.defaults.length)) {
      return 'Invalid binding alternatives';
    }
    const candidate = new Map(this.overrides).set(
      binding.id,
      chords.map((chord) => ({ ...chord })),
    );
    const conflict = bindingConflict(this.bindings, candidate, debugRun);
    if (conflict) {
      return conflict;
    }
    const suspended = new Map(this.suspended);
    suspended.delete(binding.id);
    return this.commit(candidate, suspended);
  }
  reset(): string | undefined {
    const read = this.readStored();
    // Stored text that is no longer preferences is what a reset is for; a store that cannot be read is left alone.
    if ('failed' in read && read.failed === 'blocked') {
      return NOT_READ;
    }
    return this.commit(new Map(), new Map());
  }
  /** A change that cannot be stored is not made: no other page would see it, and it would be gone on reload. */
  private commit(
    overrides: Map<string, readonly Chord[]>,
    suspended: ReadonlyMap<string, readonly Chord[]>,
  ): string | undefined {
    try {
      const preferences = new Map([...suspended, ...overrides]);
      if (preferences.size > 0) {
        this.storage?.setItem(BINDINGS_STORAGE_KEY, JSON.stringify(Object.fromEntries(preferences)));
      } else {
        this.storage?.removeItem(BINDINGS_STORAGE_KEY);
      }
    } catch {
      return NOT_STORED;
    }
    // With nothing left stored, what was said about stored rows is out of date.
    if (overrides.size + suspended.size === 0) {
      this.diagnostics.length = 0;
    }
    this.overrides = overrides;
    this.suspended.clear();
    for (const [id, chords] of suspended) {
      this.suspended.set(id, chords);
    }
    this.changed(true);
    return undefined;
  }
  subscribe(listener: (bindingsChanged: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  setLayout(layout: ReadonlyMap<string, string>): void {
    this.layout = layout;
    this.changed(false);
  }
  /** Names the fixed pointer input of each pointer action that has no binding. */
  setPointerLabels(labels: Readonly<Record<string, string>>): void {
    this.pointerLabels = labels;
    this.changed(false);
  }
  async loadLayout(): Promise<void> {
    try {
      const layout = await this.keyboardLayout();
      if (layout) {
        this.setLayout(layout);
      }
    } catch {
      /* Physical-code labels remain available without browser permission. */
    }
  }
  private changed(bindingsChanged: boolean): void {
    this.revision += 1;
    for (const listener of this.listeners) {
      listener(bindingsChanged);
    }
  }
}
