// @vitest-environment happy-dom
// The Work on screen of a car about to come off its last wheel, on the screen's own DOM.

import { actionText } from '@skelly/engine/input';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { expect, it, vi } from 'vitest';
import { scale } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { jobOf, LAST, oneWheelLeft, onRoof } from './vehicleLyingSupport.ts';

const inTheWay = actionText(registry).vehicleParts.inTheWay.other;

/** The screen over the last wheel, and an actor to put on the car's roof or well away from it. */
const overLastWheel = () => {
  const stage = oneWheelLeft();
  const { session } = stage.runtime;
  const actor = session.actors.add(registry.actors.get('shambler')!, [0, 200, 0]);
  const { body } = session.actors.store.get(actor)!;
  const roof = onRoof(stage);
  const stand = (on: boolean) => {
    body.pos = on ? roof : [roof[0], roof[1], roof[2] + 100];
  };
  const root = document.createElement('section');
  document.body.append(root);
  const controller = mountCraftPanel(root, session, {
    dispatch: (payload) => (payload.kind === 'craft.service-part' ? session.crafting.servicePart(payload) : undefined),
    notice: vi.fn(),
    sites: vehicleSites(vehicleSiteSource(session, { blockSize: scale.blockSize })),
    details: vi.fn(),
    pickSpot: vi.fn(),
  });
  return {
    stage,
    session,
    stand,
    /** One update, and what the screen then shows. */
    shown: () => {
      controller.update(true, { target: { kind: 'vehicle', id: stage.id }, operation: 'take_apart', site: LAST });
      const start = root.querySelector<HTMLButtonElement>('.craft-start')!;
      return {
        start,
        offered: start.getAttribute('aria-disabled') === 'false',
        reason: root.querySelector('.craft-reason')?.textContent,
      };
    },
    dispose: () => {
      controller.update(false);
      root.remove();
    },
  };
};

it('takes back a removal and offers it again as somebody steps onto the car and off, at the same reach', () => {
  const screen = overLastWheel();
  const { session, stand, shown } = screen;
  try {
    stand(false);
    expect(shown().offered).toBe(true);
    const reach = session.reach();
    stand(true);
    expect(shown()).toMatchObject({ offered: false, reason: inTheWay });
    stand(false);
    expect(shown().offered).toBe(true);
    // Nothing the screen reads of the player changed, so only judging again could have shown any of it.
    expect(session.reach()).toBe(reach);
    shown().start.click();
    expect(jobOf(screen.stage).work?.kind).toBe('partService');
  } finally {
    screen.dispose();
  }
});

it('judges a press by where bodies stand then, not by what the screen last showed', () => {
  const screen = overLastWheel();
  const { stand, shown } = screen;
  try {
    stand(false);
    const { start, offered } = shown();
    expect(offered).toBe(true);
    stand(true);
    start.click();
    expect(jobOf(screen.stage)).toBeUndefined();
    expect(shown()).toMatchObject({ offered: false, reason: inTheWay });
  } finally {
    screen.dispose();
  }
});
