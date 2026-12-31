import { Window } from 'happy-dom';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { mountMenuPointer } from '../src/ui/menuPointer.ts';
import { wheelPixels } from '../src/ui/wheel.ts';

const dom = new Window();
for (const key of ['document', 'HTMLElement', 'Element', 'WheelEvent', 'MutationObserver'] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: dom[key] });
}
Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, value: dom.getComputedStyle.bind(dom) });
document.body.innerHTML =
  '<canvas></canvas><div id="game-cursor"></div><div id="overlay" hidden></div><div id="outer"><div id="pane"><span id="item">Item</span></div></div>';
const canvas = document.querySelector('canvas')!;
const input = { locked: true, menuPointer: true, cursorX: 20, cursorY: 40, moveMenuCursor: () => undefined };
const pane = document.querySelector<HTMLElement>('#pane')!;
const outer = document.querySelector<HTMLElement>('#outer')!;
const item = document.querySelector<HTMLElement>('#item')!;
const overlay = document.querySelector<HTMLElement>('#overlay')!;
for (const element of [pane, outer]) {
  element.style.overflowY = 'auto';
  Object.defineProperty(element, 'clientHeight', { configurable: true, value: 100 });
  Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 600 });
}
Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => item });
mountMenuPointer({ input, canvas, cursor: document.querySelector<HTMLElement>('#game-cursor')! });
let gameplayWheels = 0;
canvas.addEventListener('wheel', () => {
  gameplayWheels += 1;
});
const wheel = (target: Element, deltaY = 1, deltaMode = 2) => {
  const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY, deltaMode });
  target.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  input.locked = true;
  input.menuPointer = true;
  overlay.hidden = true;
  pane.scrollTop = 0;
  outer.scrollTop = 0;
  gameplayWheels = 0;
});
afterAll(() => dom.happyDOM.abort());

describe('shared menu wheel routing', () => {
  it('uses the nearest pane under the locked cursor, but the actual event target when free', () => {
    expect(wheel(canvas).defaultPrevented).toBe(true);
    expect(pane.scrollTop).toBe(100);
    expect(outer.scrollTop).toBe(0);
    expect(gameplayWheels).toBe(0);
    input.locked = false;
    input.menuPointer = false;
    expect(wheel(item, -2, 1).defaultPrevented).toBe(true);
    expect(pane.scrollTop).toBe(68);
  });

  it('passes the wheel from a pane that fits to the pane around it that can scroll, never the page or game', () => {
    Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 100 });
    try {
      expect(wheel(canvas).defaultPrevented).toBe(true);
      expect(outer.scrollTop).toBe(100);
      expect(gameplayWheels).toBe(0);
      input.locked = false;
      input.menuPointer = false;
      expect(wheel(item, 2, 1).defaultPrevented).toBe(true);
      expect(outer.scrollTop).toBe(132);
    } finally {
      Object.defineProperty(pane, 'scrollHeight', { configurable: true, value: 600 });
    }
  });

  it('still consumes a free-pointer wheel when no pane under it can scroll, so the page never scrolls', () => {
    for (const element of [pane, outer]) {
      Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 100 });
    }
    input.locked = false;
    input.menuPointer = false;
    try {
      expect(wheel(item, 2, 1).defaultPrevented).toBe(true);
    } finally {
      for (const element of [pane, outer]) {
        Object.defineProperty(element, 'scrollHeight', { configurable: true, value: 600 });
      }
    }
  });

  it('leaves the existing build wheel and locked main-card wheel routes untouched', () => {
    input.menuPointer = false;
    expect(wheel(canvas).defaultPrevented).toBe(false);
    input.menuPointer = true;
    overlay.hidden = false;
    expect(wheel(canvas).defaultPrevented).toBe(false);
    expect(pane.scrollTop).toBe(0);
    expect(gameplayWheels).toBe(2);
  });

  it('turns a Shift wheel sideways only where something under the cursor can scroll that way', () => {
    const shiftWheel = () => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 1, deltaMode: 2 });
      // happy-dom's WheelEvent drops the modifier keys of its init.
      Object.defineProperty(event, 'shiftKey', { value: true });
      canvas.dispatchEvent(event);
    };
    shiftWheel();
    expect([pane.scrollTop, pane.scrollLeft]).toEqual([100, 0]);

    pane.scrollTop = 0;
    pane.style.overflowX = 'auto';
    Object.defineProperty(pane, 'clientWidth', { configurable: true, value: 100 });
    Object.defineProperty(pane, 'scrollWidth', { configurable: true, value: 600 });
    try {
      shiftWheel();
      expect([pane.scrollTop, pane.scrollLeft]).toEqual([0, 100]);
    } finally {
      pane.style.overflowX = '';
      pane.scrollLeft = 0;
      Object.defineProperty(pane, 'scrollWidth', { configurable: true, value: 100 });
    }
  });

  it('converts line and page wheel units to pixels', () => {
    expect(wheelPixels(3, 1, 400)).toBe(48);
    expect(wheelPixels(1, 2, 400)).toBe(400);
    expect(wheelPixels(120, 0, 400)).toBe(120);
  });
});
