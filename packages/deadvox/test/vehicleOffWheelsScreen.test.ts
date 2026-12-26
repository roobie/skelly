// @vitest-environment happy-dom
// The Work on screen of a car about to come off its last wheel, on the screen's own DOM.

import { actionText } from '@skelly/engine/input';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { expect, it, vi } from 'vitest';
import { scale } from './snapshotTestSupport.ts';
import { registry } from './vehicleDriveReplaySupport.ts';
import { jobOf, LAST, oneWheelLeft, onRoof } from './vehicleLyingSupport.ts';

it('offers a removal again once somebody who stood on the car has left', () => {
  const stage = oneWheelLeft();
  const { session, sim } = stage.runtime;
  const actor = session.actors.add(registry.actors.get('shambler')!, [0, 200, 0]);
  const { body } = session.actors.store.get(actor)!;
  body.pos = onRoof(stage);
  const root = document.createElement('section');
  document.body.append(root);
  const controller = mountCraftPanel(root, session, {
    dispatch: (payload) => (payload.kind === 'craft.service-part' ? session.crafting.servicePart(payload) : undefined),
    notice: vi.fn(),
    sites: vehicleSites(vehicleSiteSource(session, { blockSize: scale.blockSize })),
    details: vi.fn(),
    pickSpot: vi.fn(),
  });
  const onScreen = () => {
    controller.update(true, { target: { kind: 'vehicle', id: stage.id }, operation: 'take_apart', site: LAST });
    return root.querySelector<HTMLButtonElement>('.craft-start')!;
  };
  try {
    expect(onScreen().getAttribute('aria-disabled')).toBe('true');
    expect(root.querySelector('.craft-reason')?.textContent).toBe(actionText(registry).vehicleParts.inTheWay.other);
    const reach = session.reach();
    body.pos = [body.pos[0], body.pos[1], body.pos[2] + 100];
    // Long enough to be asked again, with nothing that reach reads changed.
    sim.scheduler.advance(0.6);
    expect(session.reach()).toBe(reach);
    expect(onScreen().getAttribute('aria-disabled')).toBe('false');
    onScreen().click();
    expect(jobOf(stage).work?.kind).toBe('partService');
  } finally {
    controller.update(false);
    root.remove();
  }
});
