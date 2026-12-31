import {
  BINDINGS_STORAGE_KEY,
  type Binding,
  BindingRegistry,
  type Chord,
  chordIssue,
  chordModifierIssue,
  INVENTORY_TAB_BINDINGS,
  type InputContext,
  isHeld,
  type KeyboardLayoutSource,
  type Modifier,
  modifierCodes,
  modifiers,
  type PreferenceStorage,
  type Refusal,
} from '@skelly/engine/input';

const INVENTORY_CONTROL_BINDINGS: ReadonlySet<string> = new Set([
  'inventory.control-previous',
  'inventory.control-next',
  'inventory.control-activate',
  'ui.inventory-toggle',
]);
const INVENTORY_FIND_ARROW_BINDINGS: ReadonlySet<string> = new Set(['inventory.previous', 'inventory.next']);
const INVENTORY_COMBO_BOX_BINDINGS: ReadonlySet<string> = new Set([
  'ui.inventory-toggle',
  ...INVENTORY_TAB_BINDINGS.map(({ action }) => action),
]);
// Browser shortcuts shown by the fullscreen option; Escape is locked separately, not a Ctrl shortcut.
export const BROWSER_CHORD_LOCK_CODES: string[] = ['KeyW', 'KeyT', 'KeyN', 'Tab'];
const browserStorage = (): PreferenceStorage | undefined => {
  if (typeof globalThis.window === 'undefined') {
    return;
  }
  try {
    return globalThis.window.localStorage;
  } catch {
    // Denied storage must not veto play, but a change made over it must be refused rather than look stored.
    const denied = () => {
      throw new Error('Browser storage is denied');
    };
    return { getItem: () => null, setItem: denied, removeItem: denied };
  }
};
export interface KeyboardState {
  readonly context: InputContext;
  readonly debug: boolean;
}
export interface KeyTraceEntry {
  readonly kind: 'down' | 'up' | 'context' | 'cancel' | 'focus' | 'blur' | 'visibility' | 'pointer-lock';
  readonly at: number;
  readonly context: InputContext;
  readonly focus: 'editable' | 'other';
  readonly hidden: boolean;
  readonly pointerLocked: boolean;
  readonly down: readonly string[];
  readonly blocked: readonly string[];
  readonly active: readonly { code: string; action: string }[];
  readonly reason?: string;
  readonly code?: string;
  readonly repeat?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
  readonly isComposing?: boolean;
  readonly isTrusted?: boolean;
  readonly accepted?: boolean;
}
export interface InputCommand {
  readonly action: string;
  readonly phase: 'down' | 'up';
  readonly at: number;
}
type KeyEvent = Pick<
  KeyboardEvent,
  'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'repeat' | 'isComposing' | 'timeStamp'
>;
type ForwardedKey = Pick<
  KeyboardEvent,
  'code' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'repeat' | 'isComposing'
>;
const flags: Readonly<Record<Modifier, keyof Pick<KeyboardEvent, 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>>> = {
  shift: 'shiftKey',
  alt: 'altKey',
  ctrl: 'ctrlKey',
  meta: 'metaKey',
};
const eventChordModifiers = (event: KeyEvent, owned: (modifier: Modifier) => boolean = () => false): Modifier[] =>
  modifiers.filter((modifier) => event[flags[modifier]] && modifierCodes[event.code] !== modifier && !owned(modifier));
export const capturedChord = (event: KeyEvent): Chord | Refusal => {
  const active = eventChordModifiers(event);
  const issue = chordModifierIssue(event.code, active);
  if (issue) {
    return issue;
  }
  if (active.length > 1) {
    return { why: 'twoModifiers' };
  }
  const chord: Chord = { code: event.code, ...(active[0] ? { modifier: active[0] } : {}) };
  return chordIssue(chord) ?? chord;
};
const browserEscape = (event: Pick<KeyboardEvent, 'code'>): boolean => event.code === 'Escape';
const chromeDevtoolsShortcut = (
  event: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'altKey'>,
): boolean =>
  event.code === 'F12' ||
  (event.ctrlKey && event.shiftKey && ['KeyC', 'KeyI', 'KeyJ'].includes(event.code)) ||
  (event.metaKey && event.altKey && ['KeyI', 'KeyJ'].includes(event.code)) ||
  (event.metaKey && event.shiftKey && event.code === 'KeyC');
const nativeActivation = (event: Pick<KeyboardEvent, 'code'>): boolean =>
  event.code === 'Enter' || event.code === 'Space';
/** What a key does in the game's combo box (`src/ui/comboBox.ts`). Like a native list control's keys, these are fixed. */
export type ComboBoxKey = 'next' | 'previous' | 'collapse' | 'choose' | 'close';
export const comboBoxKey = (event: Event): ComboBoxKey | undefined => {
  if (!(event instanceof KeyboardEvent) || event.defaultPrevented) {
    return;
  }
  if (event.key === 'ArrowDown') {
    return 'next';
  }
  if (event.key === 'ArrowUp') {
    return event.altKey ? 'collapse' : 'previous';
  }
  if (event.key === 'Enter') {
    return 'choose';
  }
  return event.key === 'Escape' || event.key === 'Tab' ? 'close' : undefined;
};
/** Which way an arrow key steps an open action menu. Like a native list control's keys, these are fixed. */
const CHOICE_STEPS: ReadonlyMap<string, number> = new Map([
  ['ArrowDown', 1],
  ['ArrowRight', 1],
  ['ArrowUp', -1],
  ['ArrowLeft', -1],
]);
/** Whether a key leaves the inventory Find field without changing its filter (`src/ui/findField.ts`). */
export const blursFindField = (event: Event): boolean =>
  event instanceof KeyboardEvent && (event.key === 'Escape' || event.key === 'Enter');
const typesCharacter = (event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean =>
  event.key.length === 1 && !(event.ctrlKey || event.metaKey || event.altKey);
/** Controls the browser activates on Enter. */
const ENTER_ACTIVATED = 'button,a[href],summary';
/** Choices the browser toggles on Space; they take no typing. */
const CHOICE_INPUT = 'input[type="checkbox"],input[type="radio"]';
const RANGE_INPUT = 'input[type="range"]';
const SPACE_ACTIVATED = `button,summary,${CHOICE_INPUT}`;
const pageControl = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  Boolean(target.closest(`${ENTER_ACTIVATED},[role="button"],input,select,textarea,label,[contenteditable="true"]`));
/** A focused control owns the Enter or Space its native activation answers, ahead of any binding on that key. */
const nativeControlKey = (event: KeyboardEvent): boolean =>
  nativeActivation(event) &&
  event.target instanceof Element &&
  event.target.matches(event.code === 'Enter' ? ENTER_ACTIVATED : SPACE_ACTIVATED);
/** Native range stepping owns its navigation keys. */
const nativeRangeKey = (event: KeyboardEvent): boolean =>
  event.target instanceof Element &&
  event.target.matches(RANGE_INPUT) &&
  ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.code);
const nativeOwnedKey = (event: KeyboardEvent): boolean => nativeControlKey(event) || nativeRangeKey(event);
const focusedInventoryBindings = (event: KeyboardEvent): ReadonlySet<string> | undefined => {
  if (!(event.target instanceof HTMLElement)) {
    return undefined;
  }
  if (typesCharacter(event)) {
    return undefined;
  }
  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Backspace', 'Delete'].includes(event.code)) {
    return INVENTORY_CONTROL_BINDINGS;
  }
  if (event.target.matches('[data-inventory-find-list]')) {
    // Vertical arrows can select an item; horizontal arrows still belong to native caret editing.
    return event.code === 'ArrowUp' || event.code === 'ArrowDown' ? INVENTORY_FIND_ARROW_BINDINGS : undefined;
  }
  if (event.target.matches('[data-plan-cell]')) {
    // A floor plan's arrows move it a cell at a time.
    return INVENTORY_CONTROL_BINDINGS;
  }
  return event.target.matches('[role="combobox"]') ? INVENTORY_COMBO_BOX_BINDINGS : undefined;
};
/** Text entry owns typed keys; checkbox, radio, range and colour controls take no typing, so their bindings stay live. */
const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  !target.closest('[hidden]') &&
  !target.matches(`${CHOICE_INPUT},${RANGE_INPUT},input[type="color"]`) &&
  (target.isContentEditable || Boolean(target.closest('input,textarea,select,[contenteditable="true"]')));
const debugPanelField = (target: EventTarget | null): target is HTMLElement =>
  target instanceof HTMLElement &&
  Boolean(target.closest('[data-debug-controls]')) &&
  target.matches('input,textarea,select,[role="combobox"]');
export type InputCancellationReason =
  | 'manual'
  | 'context-change'
  | 'window-blur'
  | 'document-hidden'
  | 'pointer-lock-lost'
  | 'modifier-state-lost';

export const shouldCancelInputForViewerFocus = (reason: InputCancellationReason, replaying: boolean): boolean =>
  !(
    replaying &&
    (reason === 'window-blur' ||
      reason === 'document-hidden' ||
      reason === 'pointer-lock-lost' ||
      reason === 'modifier-state-lost')
  );

const keepsGate = (action: string): boolean => action === 'debug.gate';

export class KeyboardInput {
  private readonly down = new Set<string>();
  private readonly blocked = new Set<string>();
  private readonly active = new Map<string, string>();
  /** A modifier pressed during binding capture: it may start a chord, so it is captured alone only on its release. */
  private captureModifier: KeyEvent | undefined;
  private escapeLeftDebugPanelField = false;
  private state: KeyboardState = { context: 'title', debug: false };
  private removeListeners: (() => void) | undefined;
  trace: ((entry: KeyTraceEntry) => void) | undefined;
  context: () => KeyboardState = () => this.state;
  command: (command: InputCommand) => void = () => undefined;
  cancelled: (preservePointer?: boolean, reason?: InputCancellationReason) => void = () => undefined;
  escape: () => void = () => undefined;
  /** Steps an open action menu; false when none is open, so the key keeps its binding. */
  choiceStep: (direction: number) => boolean = () => false;
  capture: ((chord: Chord | Refusal | undefined) => void) | undefined;
  /** Whether a mouse press during capture is the chord; one on a page control operates the control instead. */
  capturesPointer: (event: MouseEvent) => boolean = (event) => !pageControl(event.target);
  readonly registry: BindingRegistry;
  constructor(registry: BindingRegistry) {
    this.registry = registry;
    registry.subscribe((bindingsChanged) => {
      if (bindingsChanged) {
        this.cancel();
      }
    });
  }
  private traceCode(code: string): boolean {
    return (
      code.startsWith('Shift') ||
      code.startsWith('Alt') ||
      (!code.startsWith('Mouse') &&
        this.registry.bindings.some(
          (binding) =>
            binding.id.startsWith('movement.') && this.registry.chords(binding.id).some((chord) => chord.code === code),
        ))
    );
  }
  private recordTrace(kind: KeyTraceEntry['kind'], detail: Partial<KeyTraceEntry> = {}): void {
    if (!(this.trace && this.state.debug)) {
      return;
    }
    const focus: KeyTraceEntry['focus'] = editable(document.activeElement) ? 'editable' : 'other';
    const entry = {
      kind,
      at: performance.now(),
      context: this.state.context,
      focus,
      hidden: document.hidden,
      pointerLocked: Boolean(document.pointerLockElement),
      down: [...this.down].filter((code) => this.traceCode(code)),
      blocked: [...this.blocked].filter((code) => this.traceCode(code)),
      active: [...this.active].filter(([code]) => this.traceCode(code)).map(([code, action]) => ({ code, action })),
      ...detail,
    };
    if (entry.focus === 'editable') {
      const { code: _code, ...redacted } = entry;
      this.trace({ ...redacted, down: [], blocked: [], active: [] });
    } else {
      this.trace(entry);
    }
  }
  private traceDown(event: KeyEvent, accepted: boolean, reason: string): boolean {
    if (this.trace && this.state.debug && this.traceCode(event.code)) {
      this.recordTrace('down', { ...this.traceEvent(event), accepted, reason });
    }
    return accepted;
  }
  private traceEvent(event: KeyEvent): Partial<KeyTraceEntry> {
    return {
      at: event.timeStamp,
      code: event.code,
      repeat: event.repeat,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      metaKey: event.metaKey,
      isComposing: event.isComposing,
      isTrusted: 'isTrusted' in event && event.isTrusted === true,
    };
  }
  private gatedBindingHeld(code: string, bindings: readonly Binding[] = this.registry.bindings): boolean {
    return bindings.some(
      (binding) =>
        binding.contexts.includes(this.state.context) &&
        (!binding.debug || this.state.debug) &&
        Boolean(binding.gate && this.held(binding.gate)) &&
        this.registry.chords(binding.id).some((chord) => chord.code === code),
    );
  }
  private unmatchedDown(event: KeyEvent, text: boolean, allowWhileEditing?: ReadonlySet<string>): boolean {
    if (this.trace && this.state.debug) {
      this.traceDown(event, false, this.unmatchedReason(event, text, allowWhileEditing));
    }
    return false;
  }
  private unmatchedReason(event: KeyEvent, text: boolean, allowWhileEditing?: ReadonlySet<string>): string {
    let candidates = this.registry.bindings.filter((binding) =>
      this.registry.chords(binding.id).some((chord) => chord.code === event.code),
    );
    const stages: readonly [string, (binding: Binding) => boolean][] = [
      ['unbound', () => true],
      ['context', (binding) => binding.contexts.includes(this.state.context)],
      ['debug-only', (binding) => !binding.debug || this.state.debug],
      [
        'editing',
        (binding) =>
          !text ||
          Boolean(binding.text || allowWhileEditing?.has(binding.id) || this.gatedBindingHeld(event.code, [binding])),
      ],
      [
        'gate',
        (binding) =>
          binding.gate
            ? this.gatedBindingHeld(event.code, [binding])
            : !this.held('debug.gate') || binding.id === 'debug.gate' || binding.id === 'ui.main-menu-toggle',
      ],
    ];
    for (const [reason, predicate] of stages) {
      candidates = candidates.filter(predicate);
      if (candidates.length === 0) {
        return reason;
      }
    }
    return 'modifiers';
  }
  held(action: string): boolean {
    return [...this.active.values()].includes(action);
  }
  sync(): void {
    const next = this.context();
    if (next.context !== 'debug-panel') {
      this.escapeLeftDebugPanelField = false;
    }
    if (next.context !== this.state.context || next.debug !== this.state.debug) {
      // Movement remains valid across the reading-to-play transition, so its initiating key must pass through. A
      // world-interaction hold itself moves between play, picking and carrying, so cancelling it there would drop the
      // hold that keeps its choice list open. Into or out of a car it is dropped, as what it was pressed on is no
      // longer what it would act on.
      // A debug gate held into or out of a car is dropped with the rest: the car's keys must not wait on a gate
      // taken before the car, nor the gate outlive it.
      const inCar = (context: InputContext): boolean => context === 'driving' || context === 'seated';
      const crossesCar = inCar(next.context) !== inCar(this.state.context);
      const continues = (action: string): boolean =>
        (!crossesCar && keepsGate(action)) ||
        ((action.startsWith('movement.') || (!crossesCar && action === 'world.interact')) &&
          this.registry.binding(action)?.contexts.includes(next.context) === true);
      this.cancel(continues, false, 'context-change');
      this.state = next;
      this.recordTrace('context');
    }
  }
  /** Forgets every held key but those whose action `keeps` and, with `preservePointer`, the mouse buttons. */
  cancel(
    keeps: (action: string) => boolean = () => false,
    preservePointer = false,
    reason: InputCancellationReason = 'manual',
  ): void {
    this.captureModifier = undefined;
    for (const code of this.down) {
      const action = this.active.get(code);
      if ((action !== undefined && keeps(action)) || (preservePointer && code.startsWith('Mouse'))) {
        continue;
      }
      this.blocked.add(code);
      this.active.delete(code);
    }
    this.recordTrace('cancel', { reason });
    this.cancelled(preservePointer, reason);
  }
  /** Leaves a debug-panel edit without applying its Escape to the panel itself. */
  private leaveDebugPanelField(): boolean {
    if (this.context().context !== 'debug-panel' || !debugPanelField(document.activeElement)) {
      return false;
    }
    document.activeElement.blur();
    return true;
  }
  debugPanelPointerUnlocked(): boolean {
    return this.context().context === 'debug-panel' && (this.escapeLeftDebugPanelField || this.leaveDebugPanelField());
  }
  private escapePressed(event: KeyEvent): false {
    if (!event.repeat) {
      this.escapeLeftDebugPanelField = this.leaveDebugPanelField();
      if (!this.escapeLeftDebugPanelField) {
        this.escape();
      }
    }
    return false;
  }
  pressForwarded(event: ForwardedKey): boolean {
    return this.press(new KeyboardEvent('keydown', event));
  }
  releaseForwarded(event: ForwardedKey): void {
    this.release(new KeyboardEvent('keyup', event));
  }
  release(event: KeyEvent): void {
    // A release that follows a change of owner is the outgoing context's, which the change already cancelled.
    this.sync();
    if (browserEscape(event)) {
      this.escapeLeftDebugPanelField = false;
    }
    if (this.captureModifier?.code === event.code) {
      const modifier = this.captureModifier;
      this.captureModifier = undefined;
      this.capture?.(capturedChord(modifier));
    }
    this.down.delete(event.code);
    this.blocked.delete(event.code);
    const action = this.active.get(event.code);
    this.active.delete(event.code);
    if (action) {
      this.command({ action, phase: 'up', at: event.timeStamp });
    }
    if (this.trace && this.traceCode(event.code)) {
      this.recordTrace('up', this.traceEvent(event));
    }
    const modifier = modifierCodes[event.code];
    if (
      modifier &&
      [...this.active].some(([code, id]) =>
        this.registry.chords(id).some((chord) => chord.code === code && chord.modifier === modifier),
      )
    ) {
      this.cancel();
    }
  }
  private capturePress(event: KeyEvent): boolean {
    if (browserEscape(event)) {
      this.capture?.(undefined);
      return false;
    }
    const lone = capturedChord(event);
    if (!(event.repeat || 'why' in lone) && modifierCodes[event.code]) {
      this.captureModifier = event;
    } else if (!event.repeat) {
      this.captureModifier = undefined;
      this.capture?.(lone);
    }
    return !chordModifierIssue(event.code, eventChordModifiers(event));
  }
  pressPointer(
    button: number,
    event: Pick<MouseEvent, 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'timeStamp'>,
  ): boolean {
    if (!Number.isInteger(button) || button < 0 || button > 4) {
      return false;
    }
    // A native event's fields are inherited getters, which a spread would drop.
    const { shiftKey, altKey, ctrlKey, metaKey, timeStamp } = event;
    return this.press({
      code: `Mouse${button}`,
      shiftKey,
      altKey,
      ctrlKey,
      metaKey,
      timeStamp,
      repeat: false,
      isComposing: false,
    });
  }
  releasePointer(button: number, timeStamp: number): void {
    if (Number.isInteger(button) && button >= 0 && button <= 4) {
      this.release({
        code: `Mouse${button}`,
        shiftKey: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        timeStamp,
      });
    }
  }
  private refusedDown(event: KeyEvent, text: boolean, browserModifier: boolean): boolean {
    const blocked = this.blocked.has(event.code);
    // A rejected held edge must not click a button that acquired focus during the transfer.
    const blockNativeActivation = blocked && !browserModifier && !text && nativeActivation(event);
    return this.traceDown(event, blockNativeActivation, blocked ? 'blocked' : 'browser-modifier');
  }
  press(event: KeyEvent, text = false, allowWhileEditing?: ReadonlySet<string>): boolean {
    this.sync();
    this.down.add(event.code);
    if (event.isComposing) {
      return this.traceDown(event, false, 'composing');
    }
    if (this.capture) {
      return this.traceDown(event, this.capturePress(event), 'binding-capture');
    }
    if (browserEscape(event)) {
      return this.escapePressed(event);
    }
    const step = CHOICE_STEPS.get(event.code);
    if (!text && step !== undefined && this.choiceStep(step)) {
      return this.traceDown(event, true, 'accepted');
    }
    const chordModifiers = eventChordModifiers(event, (modifier) =>
      [...this.active].some(
        ([code, action]) => modifierCodes[code] === modifier && isHeld(this.registry.binding(action)!),
      ),
    );
    const browserModifier = chordModifierIssue(event.code, chordModifiers) !== undefined;
    if (this.blocked.has(event.code) || browserModifier) {
      return this.refusedDown(event, text, browserModifier);
    }
    const gate = this.held('debug.gate');
    const matches = this.registry.bindings.filter(
      (binding) =>
        binding.contexts.includes(this.state.context) &&
        (!binding.debug || this.state.debug) &&
        (!text || binding.text || allowWhileEditing?.has(binding.id) || this.gatedBindingHeld(event.code, [binding])) &&
        (binding.gate
          ? this.gatedBindingHeld(event.code, [binding])
          : !gate || binding.id === 'debug.gate' || binding.id === 'ui.main-menu-toggle') &&
        this.registry.chords(binding.id).some(
          (chord) =>
            chord.code === event.code &&
            modifiers.every((modifier) => {
              const ownedHeldModifier =
                !chord.modifier &&
                [...this.active].some(
                  ([code, action]) => modifierCodes[code] === modifier && isHeld(this.registry.binding(action)!),
                );
              const gateModifier =
                binding.gate &&
                [...this.active].some(
                  ([code, action]) =>
                    action === binding.gate &&
                    this.registry
                      .chords(action)
                      .some((gateChord) => gateChord.code === code && gateChord.modifier === modifier),
                );
              return (
                modifierCodes[chord.code] === modifier ||
                Boolean(event[flags[modifier]]) ===
                  (chord.modifier === modifier || ownedHeldModifier || Boolean(gateModifier))
              );
            }),
        ),
    );
    const [selectedBinding] = matches;
    if (!selectedBinding) {
      return this.unmatchedDown(event, text, allowWhileEditing);
    }
    if (!event.repeat || selectedBinding.repeat) {
      if (!this.active.has(event.code)) {
        this.active.set(event.code, selectedBinding.id);
        if (selectedBinding.id === 'debug.gate') {
          this.cancel(keepsGate, true);
        }
      }
      this.command({ action: selectedBinding.id, phase: 'down', at: event.timeStamp });
      this.sync();
    }
    return this.traceDown(event, true, 'accepted');
  }
  private playingBrowserChord(event: KeyboardEvent): boolean {
    return (
      event.cancelable &&
      ['play', 'carrying', 'picking'].includes(this.context().context) &&
      Boolean(document.pointerLockElement) &&
      ((!modifierCodes[event.code] && (event.ctrlKey || event.metaKey || event.altKey)) ||
        modifierCodes[event.code] === 'alt') &&
      !editable(event.target) &&
      !this.capture
    );
  }
  /**
   * Focus left the document, so a held key's release may go elsewhere. Held state is forgotten rather than
   * blocked: a block lasts until a release this document may never see, refusing the key's next press.
   */
  private focusLost(reason: InputCancellationReason): void {
    if (reason !== 'pointer-lock-lost') {
      this.escapeLeftDebugPanelField = false;
    }
    this.cancel(undefined, false, reason);
    this.down.clear();
    this.blocked.clear();
    this.active.clear();
  }
  private reconcileModifiers(event: {
    readonly code?: string;
    readonly altKey: boolean;
    readonly getModifierState?: (key: string) => boolean;
  }): void {
    // A modifier's own edge can carry inconsistent flags. Only another input can contradict a missing release.
    if (modifierCodes[event.code ?? ''] === 'alt') {
      return;
    }
    const alt = event.getModifierState?.('Alt') ?? event.altKey;
    if (!alt && [...this.down].some((code) => modifierCodes[code] === 'alt')) {
      // Browser chrome may have swallowed movement releases as well; none of that ownership is safe to retain.
      this.focusLost('modifier-state-lost');
    }
  }
  reconcileFocus(): void {
    if (this.down.size === 0) {
      return;
    }
    if (document.hidden) {
      this.focusLost('document-hidden');
    } else if (!document.hasFocus()) {
      this.focusLost('window-blur');
    } else if (['play', 'carrying', 'picking'].includes(this.context().context) && !document.pointerLockElement) {
      this.focusLost('pointer-lock-lost');
    }
  }
  windowBlurred(): void {
    this.recordTrace('blur');
    this.focusLost('window-blur');
  }
  visibilityChanged(): void {
    this.recordTrace('visibility');
    if (document.hidden) {
      this.focusLost('document-hidden');
    }
  }
  install(): () => void {
    if (this.removeListeners) {
      return this.removeListeners;
    }
    const debugControl = (target: EventTarget | null): boolean =>
      target instanceof HTMLElement &&
      Boolean(target.closest('button,a,[role="button"],input[type="checkbox"]')?.closest('[data-debug-controls]'));
    const keyDown = (event: KeyboardEvent) => {
      if (this.playingBrowserChord(event)) {
        event.preventDefault();
      }
      this.reconcileModifiers(event);
      // DevTools shortcuts are cancelled outside play too, where the browser exposes a cancelable event.
      if (event.cancelable && chromeDevtoolsShortcut(event) && !editable(event.target) && !this.capture) {
        this.traceDown(event, false, 'browser-shortcut');
        event.preventDefault();
        return;
      }
      if (debugControl(event.target) && nativeActivation(event) && !this.capture && !this.held('debug.gate')) {
        this.traceDown(event, false, 'native-control');
        event.preventDefault();
        return;
      }
      // A key blocked since before focus moved is refused by `press` instead, so a held edge clicks nothing.
      if (
        nativeOwnedKey(event) &&
        !this.capture &&
        !this.blocked.has(event.code) &&
        !this.gatedBindingHeld(event.code)
      ) {
        this.traceDown(event, false, 'native-control');
        return;
      }
      const text = editable(event.target);
      const allowed = this.context().context === 'inventory' ? focusedInventoryBindings(event) : undefined;
      if (this.press(event, text, allowed)) {
        event.preventDefault();
      }
    };
    const keyUp = (event: KeyboardEvent) => {
      if (this.playingBrowserChord(event) || (this.capture && modifierCodes[event.code] === 'alt')) {
        event.preventDefault();
      }
      this.reconcileModifiers(event);
      this.release(event);
    };
    const pointerModifiers = (event: MouseEvent) => this.reconcileModifiers(event);
    // A press on a control (Cancel, Reset, another binding) operates that control rather than being captured.
    const pointerCapture = (event: MouseEvent) => {
      if (this.capture && this.capturesPointer(event)) {
        this.pressPointer(event.button, event);
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const blur = () => this.windowBlurred();
    const windowFocus = () => {
      this.recordTrace('focus');
      // Chrome excursions can deliver the focus return without delivering the blur or releases.
      if (this.down.size > 0) {
        this.focusLost('window-blur');
      }
    };
    const visibility = () => this.visibilityChanged();
    const lock = () => {
      this.recordTrace('pointer-lock');
      if (!document.pointerLockElement) {
        this.focusLost('pointer-lock-lost');
      }
    };
    const focus = (event: FocusEvent) => {
      this.recordTrace('focus', { focus: editable(event.target) ? 'editable' : 'other' });
      if (editable(event.target)) {
        this.cancel(keepsGate);
      }
    };
    const click = (event: MouseEvent) => {
      if (event.isTrusted && event.detail === 0 && debugControl(event.target) && !this.held('debug.gate')) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    for (const type of ['mousemove', 'mousedown', 'mouseup', 'wheel'] as const) {
      globalThis.addEventListener(type, pointerModifiers, true);
    }
    globalThis.addEventListener('keydown', keyDown, true);
    globalThis.addEventListener('keyup', keyUp, true);
    globalThis.addEventListener('mousedown', pointerCapture, true);
    globalThis.addEventListener('blur', blur);
    globalThis.addEventListener('focus', windowFocus);
    globalThis.addEventListener('click', click, true);
    document.addEventListener('visibilitychange', visibility);
    document.addEventListener('pointerlockchange', lock);
    document.addEventListener('focusin', focus);
    this.removeListeners = () => {
      for (const type of ['mousemove', 'mousedown', 'mouseup', 'wheel'] as const) {
        globalThis.removeEventListener(type, pointerModifiers, true);
      }
      globalThis.removeEventListener('keydown', keyDown, true);
      globalThis.removeEventListener('keyup', keyUp, true);
      globalThis.removeEventListener('mousedown', pointerCapture, true);
      globalThis.removeEventListener('blur', blur);
      globalThis.removeEventListener('focus', windowFocus);
      globalThis.removeEventListener('click', click, true);
      document.removeEventListener('visibilitychange', visibility);
      document.removeEventListener('pointerlockchange', lock);
      document.removeEventListener('focusin', focus);
      this.escapeLeftDebugPanelField = false;
      this.removeListeners = undefined;
      this.cancel();
    };
    return this.removeListeners;
  }
}
export function forwardedActionHolds(input: KeyboardInput) {
  const held = new Map<string, number>();
  const event = (code: string): Parameters<KeyboardInput['pressForwarded']>[0] => ({
    code,
    isComposing: false,
    repeat: false,
    shiftKey: [...held.keys()].some((key) => modifierCodes[key] === 'shift'),
    ctrlKey: [...held.keys()].some((key) => modifierCodes[key] === 'ctrl'),
    altKey: [...held.keys()].some((key) => modifierCodes[key] === 'alt'),
    metaKey: [...held.keys()].some((key) => modifierCodes[key] === 'meta'),
  });
  const up = (code: string) => {
    const count = held.get(code)!;
    if (count > 1) {
      held.set(code, count - 1);
      return;
    }
    held.delete(code);
    input.releaseForwarded(event(code));
  };
  return (action: string) => {
    const [chord] = input.registry.chords(action);
    if (!chord) {
      throw new Error(`Forwarded action has no binding: ${action}`);
    }
    const modifierCode = Object.entries(modifierCodes).find(([, modifier]) => modifier === chord.modifier)?.[0];
    const codes = modifierCode ? [modifierCode, chord.code] : [chord.code];
    const acquired: string[] = [];
    const release = () => {
      for (const code of acquired.toReversed()) {
        up(code);
      }
    };
    for (const code of codes) {
      const count = held.get(code) ?? 0;
      held.set(code, count + 1);
      acquired.push(code);
      const accepted = count > 0 || input.pressForwarded(event(code));
      if (code === chord.code && !accepted) {
        release();
        throw new Error(`Forwarded action was refused: ${action}`);
      }
    }
    return release;
  };
}

const browserKeyboardLayout: KeyboardLayoutSource = () =>
  (
    globalThis.navigator as Navigator & { keyboard?: { getLayoutMap: () => Promise<ReadonlyMap<string, string>> } }
  )?.keyboard?.getLayoutMap();
/**
 * A page's keyboard over the given default keys, keeping the player's preferences in browser storage and taking in
 * what another tab writes there.
 */
export const createKeyboardInput = (defaults: readonly Binding[]): KeyboardInput => {
  const registry = new BindingRegistry(defaults, browserStorage(), browserKeyboardLayout);
  globalThis.window?.addEventListener('storage', ({ key }) => {
    // A null key is a cleared store.
    if (key === null || key === BINDINGS_STORAGE_KEY) {
      registry.reload();
    }
  });
  return new KeyboardInput(registry);
};
