// Pointer-lock mouse listeners writing the player's controls; keyboard intents come from the shared semantic owner.

import { PlayerControls } from '@skelly/engine/input';
import type { KeyboardInput } from './inputBindings.ts';

export const nextMenuCursor = (
  position: { x: number; y: number },
  movement: { x: number; y: number },
  viewport: { width: number; height: number },
): { x: number; y: number } => ({
  x: Math.max(0, Math.min(viewport.width - 1, position.x + movement.x)),
  y: Math.max(0, Math.min(viewport.height - 1, position.y + movement.y)),
});
/** Mouse 4, the side "back" button: its `button` number and its bit in `buttons`. */
const BACK_BUTTON = 3;
const BACK_MASK = 8;
const pendingLocks = new WeakMap<HTMLElement, Promise<void>>();
const unlockRequests = new WeakMap<Document, { pending: boolean }>();
const ownUnlockEvents = new WeakSet<Event>();

export function isOwnInputUnlock(event: Event): boolean {
  return ownUnlockEvents.has(event);
}

export function requestInputUnlock(): void {
  if (!document.pointerLockElement) {
    return;
  }
  let request = unlockRequests.get(document);
  if (!request) {
    const owner = document;
    request = { pending: false };
    unlockRequests.set(owner, request);
    const state = request;
    // Capture classifies the event before any menu listener, independent of registration order.
    owner.addEventListener(
      'pointerlockchange',
      (event) => {
        if (state.pending && !owner.pointerLockElement) {
          ownUnlockEvents.add(event);
        }
        state.pending = false;
      },
      true,
    );
    owner.addEventListener('pointerlockerror', () => {
      state.pending = false;
    });
  }
  request.pending = true;
  try {
    document.exitPointerLock();
  } catch (error) {
    request.pending = false;
    throw error;
  }
}

export function requestInputLock(target: HTMLElement): Promise<void> {
  const pending = pendingLocks.get(target);
  if (pending !== undefined) {
    return pending;
  }
  if (document.pointerLockElement === target) {
    return Promise.resolve();
  }
  const unlock = unlockRequests.get(document);
  if (unlock) {
    unlock.pending = false;
  }
  const request = Promise.resolve(target.requestPointerLock())
    .catch((error: unknown) => {
      // biome-ignore lint/suspicious/noConsole: preserve native permission failures for browser diagnosis.
      console.warn('Pointer lock request failed', error);
    })
    .finally(() => pendingLocks.delete(target));
  pendingLocks.set(target, request);
  return request;
}

export class Input {
  readonly controls: PlayerControls;
  menuPointer = false;
  cursorX = globalThis.innerWidth / 2;
  cursorY = globalThis.innerHeight / 2;
  private readonly target: HTMLElement;
  private readonly dominantUseAllowed: () => boolean;
  private readonly cancelOnBlurAllowed: () => boolean;
  private readonly viewerInputAllowed: () => boolean;
  private mouseLookOverride: ((movementX: number, movementY: number) => boolean) | undefined;
  private heldUseOverride: { press: (at: number) => boolean; release: (at: number) => void } | undefined;
  private lookSensitivity: { base: number; appliedPower: () => number } | undefined;
  constructor(
    target: HTMLElement,
    keyboardInput: KeyboardInput,
    {
      dominantUseAllowed = () => true,
      cancelOnBlurAllowed = () => true,
      viewerInputAllowed = () => true,
    }: {
      readonly dominantUseAllowed?: () => boolean;
      readonly cancelOnBlurAllowed?: () => boolean;
      readonly viewerInputAllowed?: () => boolean;
    } = {},
  ) {
    this.target = target;
    this.dominantUseAllowed = dominantUseAllowed;
    this.cancelOnBlurAllowed = cancelOnBlurAllowed;
    this.viewerInputAllowed = viewerInputAllowed;
    const controls = new PlayerControls({
      playing: () => this.locked && !this.menuPointer,
      viewerInputAllowed: () => this.viewerInputAllowed(),
      held: (action) => keyboardInput.held(action),
    });
    this.controls = controls;
    target.addEventListener('mousedown', (event) => {
      if (!this.viewerInputAllowed()) {
        return;
      }
      const mouse = event as MouseEvent;
      if (mouse.button === 2) {
        controls.pressRightMouse();
      }
      if (mouse.button !== BACK_BUTTON && this.locked && !this.menuPointer) {
        keyboardInput.pressPointer(mouse.button, mouse);
      }
      if (
        mouse.button === 0 &&
        !controls.dominantUseHeld &&
        this.locked &&
        !this.menuPointer &&
        this.dominantUseAllowed() &&
        !this.heldUseOverride?.press(mouse.timeStamp)
      ) {
        controls.pressDominantUse();
      }
    });
    globalThis.addEventListener('mouseup', (event) => {
      if (!this.viewerInputAllowed()) {
        return;
      }
      const mouse = event as MouseEvent;
      const { button } = mouse;
      keyboardInput.releasePointer(button, mouse.timeStamp);
      if (button === 2) {
        controls.releaseRightMouse();
      }
      if (button === 0) {
        this.heldUseOverride?.release(mouse.timeStamp);
        controls.releaseDominantUse();
      }
    });
    // The play page cancels a side button's pointerdown so it cannot navigate, which suppresses its mouse events,
    // and beside another held button it arrives as a pointermove: so Mouse 4 is followed through `buttons`.
    let backHeld = false;
    const followBackButton = (event: Event) => {
      const mouse = event as MouseEvent;
      const held = (mouse.buttons & BACK_MASK) !== 0;
      if (held === backHeld || !this.viewerInputAllowed()) {
        return;
      }
      backHeld = held;
      if (!held) {
        keyboardInput.releasePointer(BACK_BUTTON, mouse.timeStamp);
      } else if (this.locked && !this.menuPointer) {
        keyboardInput.pressPointer(BACK_BUTTON, mouse);
      }
    };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mouseup']) {
      document.addEventListener(type, followBackButton, true);
    }
    globalThis.addEventListener('blur', () => {
      if (this.cancelOnBlurAllowed()) {
        controls.cancel();
      }
    });
    document.addEventListener('pointerlockchange', () => {
      if (!this.locked && this.cancelOnBlurAllowed()) {
        controls.freeLook.clear();
      }
    });
    document.addEventListener('mousemove', (event) => {
      if (!(this.viewerInputAllowed() && this.locked && !this.menuPointer)) {
        return;
      }
      if (this.mouseLookOverride?.(event.movementX, event.movementY)) {
        return;
      }
      const { lookSensitivity } = this;
      if (!lookSensitivity) {
        throw new Error('Missing look sensitivity');
      }
      const sensitivity = lookSensitivity.base / lookSensitivity.appliedPower();
      if (!(Number.isFinite(sensitivity) && sensitivity > 0)) {
        throw new Error('Invalid look sensitivity');
      }
      controls.look(event.movementX * sensitivity, event.movementY * sensitivity);
    });
  }
  setMouseLookOverride(override: (movementX: number, movementY: number) => boolean): void {
    this.mouseLookOverride = override;
  }
  /** Lets the held item's action press take the dominant use; a press it refuses stays the ordinary use. */
  setHeldUseOverride(override: { press: (at: number) => boolean; release: (at: number) => void }): void {
    this.heldUseOverride = override;
  }
  setLookSensitivity(base: number, appliedPower: () => number): void {
    this.lookSensitivity = { base, appliedPower };
  }
  moveMenuCursor(movementX: number, movementY: number): void {
    if (!(this.locked && this.menuPointer)) {
      return;
    }
    const cursor = nextMenuCursor(
      { x: this.cursorX, y: this.cursorY },
      { x: movementX, y: movementY },
      { width: globalThis.innerWidth, height: globalThis.innerHeight },
    );
    this.cursorX = cursor.x;
    this.cursorY = cursor.y;
  }
  get locked(): boolean {
    return document.pointerLockElement === this.target;
  }
  lock(): void {
    void requestInputLock(this.target);
  }
  unlock(): void {
    if (this.locked) {
      requestInputUnlock();
    }
  }
}
