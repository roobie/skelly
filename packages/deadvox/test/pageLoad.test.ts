// @vitest-environment happy-dom
import { askBeforePageLeave, reloadPage } from '@skelly/presentation/internal/ui/pageLoad.ts';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.restoreAllMocks();
});

const leaveAsks = (): boolean => {
  const event = new Event('beforeunload', { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
};

it('a page load the game starts passes the leave ask that live play raises', () => {
  const reload = vi.spyOn(location, 'reload').mockImplementation(() => undefined);
  askBeforePageLeave(() => true);
  expect(leaveAsks()).toBe(true);

  reloadPage();

  expect(reload).toHaveBeenCalledOnce();
  expect(leaveAsks()).toBe(false);
});
