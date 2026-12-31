// @vitest-environment happy-dom
// Marking a cargo space out on a floor's plan in Work on, by pointer and by keys.

import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { markingStage } from './cargoMarkingStage.ts';
import { scale } from './snapshotTestSupport.ts';

interface Cell {
  readonly column: number;
  readonly row: number;
}

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const screen = () => {
  const { runtime, id, item, floor } = markingStage();
  const { session } = runtime;
  const root = document.createElement('section');
  document.body.append(root);
  const controller = mountCraftPanel(root, session, {
    dispatch: (payload) => (payload.kind === 'craft.service-part' ? session.crafting.servicePart(payload) : undefined),
    notice: vi.fn(),
    sites: vehicleSites(vehicleSiteSource(session, { blockSize: scale.blockSize })),
    details: vi.fn(),
    pickSpot: vi.fn(),
  });
  const shown = () =>
    controller.update(true, {
      target: { kind: 'vehicle', id },
      operation: 'take_apart',
      site: floor.region.support,
    });
  shown();
  const nameOf = ({ column, row }: Cell) => `${column},${row}`;
  const cell = (at: Cell) => root.querySelector<HTMLButtonElement>(`[data-plan-cell="${nameOf(at)}"]`)!;
  const cells = () =>
    [...root.querySelectorAll<HTMLElement>('[data-plan-cell]')].map((element) => {
      const [column, row] = element.dataset.planCell!.split(',').map(Number) as [number, number];
      return { column, row, free: element.className === 'floor-plan-cell' };
    });
  const freeAt = (column: number, row: number) =>
    cells().some((other) => other.free && other.column === column && other.row === row);
  /** The first free corner of a rectangle of free cells two wide and three long. */
  const corner = (): Cell =>
    cells().find(({ column, row }) =>
      [0, 1].every((across) => [0, 1, 2].every((along) => freeAt(column + across, row + along))),
    )!;
  const marked = () => root.querySelectorAll('[data-plan-marked="yes"]').length;
  const start = () => root.querySelector<HTMLButtonElement>('.craft-start')!;
  /** Starts, finishes the job and answers the size the tie-downs were fitted at, across and along the floor. */
  const fittedSize = () => {
    start().click();
    const job = () => runtime.inventory.vehicles.get(id)!.work;
    runtime.sim.scheduler.advance(job()!.work!.duration / runtime.sim.clock.ratio + 1);
    return item.cargo && [item.cargo[0], item.cargo[2]];
  };
  const offered = () => start().getAttribute('aria-disabled') === 'false';
  return { runtime, id, root, shown, cell, cells, corner, marked, offered, start, fittedSize };
};

it('fits the rectangle dragged on the plan', () => {
  const { shown, cell, corner, marked, offered, fittedSize } = screen();
  const from = corner();
  const to = { column: from.column + 1, row: from.row + 2 };
  expect(offered()).toBe(false);
  cell(from).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  shown();
  vi.spyOn(document, 'elementFromPoint').mockImplementation(() => cell(to));
  document.dispatchEvent(new PointerEvent('pointermove'));
  document.dispatchEvent(new PointerEvent('pointerup'));
  shown();
  expect(marked()).toBe(6);
  expect(offered()).toBe(true);
  expect(fittedSize()).toEqual([2, 3]);
});

it('marks the two corners by the keys, moving with the arrows', () => {
  const { shown, cell, corner, offered, fittedSize } = screen();
  const from = corner();
  // A keyboard's activation is a click that counts no presses.
  cell(from).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  shown();
  expect(offered()).toBe(false);
  cell(from).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code: 'ArrowRight' }));
  shown();
  cell({ column: from.column + 1, row: from.row }).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
  shown();
  expect(offered()).toBe(true);
  expect(fittedSize()).toEqual([2, 1]);
});

it('begins no rectangle on a cell that the vehicle takes', () => {
  const { runtime, id, shown, cell, cells, marked, offered, start } = screen();
  cell(cells().find(({ free }) => !free)!).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  document.dispatchEvent(new PointerEvent('pointerup'));
  shown();
  expect(marked()).toBe(0);
  expect(offered()).toBe(false);
  start().click();
  expect(runtime.inventory.vehicles.get(id)!.work).toBeUndefined();
});
