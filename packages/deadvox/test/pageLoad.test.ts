// @vitest-environment happy-dom
import {
  askBeforePageLeave,
  openPage,
  reloadForHashChange,
  reloadPage,
} from '@skelly/presentation/internal/ui/pageLoad.ts';
import { afterEach, expect, it, vi } from 'vitest';

// Live play: every departure the player makes asks.
askBeforePageLeave(() => true);

afterEach(() => {
  vi.restoreAllMocks();
});

const leaveAsks = (): boolean => {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};

/** Stubs `location.reload` as a load that fires `beforeunload` and then never commits, like one the player stops. */
const stopReloads = (): boolean[] => {
  const asked: boolean[] = [];
  vi.spyOn(location, 'reload').mockImplementation(() => {
    asked.push(leaveAsks());
  });
  return asked;
};

it('a game-started load passes the leave ask only while it starts, so a stopped or failed load leaves it armed', () => {
  const asked = stopReloads();
  expect(leaveAsks()).toBe(true);

  reloadPage();
  expect(asked).toEqual([false]);
  expect(leaveAsks()).toBe(true);

  vi.spyOn(location, 'reload').mockImplementation(() => {
    throw new Error('load refused');
  });
  expect(() => reloadPage()).toThrow('load refused');
  expect(leaveAsks()).toBe(true);
});

it('the reload after a hash change passes the leave ask only when the game made that change', () => {
  vi.spyOn(location, 'assign').mockImplementation((href) => {
    location.hash = new URL(href).hash;
  });
  const asked = stopReloads();

  openPage(new URL('#seed=2', location.href).href);
  reloadForHashChange();
  location.hash = '#seed=3';
  reloadForHashChange();

  expect(asked).toEqual([false, true]);
  expect(leaveAsks()).toBe(true);
});
