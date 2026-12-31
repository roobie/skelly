// @vitest-environment happy-dom
// Marking a cargo space out on a floor's plan in Work on, by pointer and by keys.

import { copyVehicleWorkPlacement } from '@skelly/engine/vehicles';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { mountMenuPointer } from '@skelly/presentation/internal/ui/menuPointer.ts';
import { vehicleSiteSource, vehicleSites } from '@skelly/presentation/internal/ui/vehicleSites.ts';
import { afterEach, expect, it, vi } from 'vitest';
import { markingStage } from './cargoMarkingStage.ts';
import { scale } from './snapshotTestSupport.ts';

interface Cell {
  readonly column: number;
  readonly row: number;
}

/** A forwarder stays on the document once mounted, so each is unlocked after its test. */
const locks: { locked: boolean }[] = [];

afterEach(() => {
  for (const lock of locks.splice(0)) {
    lock.locked = false;
  }
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** A locked pointer as the browser reports it, its events on the canvas and the drawn cursor over `under`. */
const lockedPointer = (under: () => Element) => {
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const input = { locked: true, menuPointer: true, cursorX: 0, cursorY: 0, moveMenuCursor: vi.fn() };
  locks.push(input);
  mountMenuPointer({ input, canvas, cursor: document.createElement('div') });
  vi.spyOn(document, 'elementFromPoint').mockImplementation(under);
  const init = { bubbles: true, cancelable: true, button: 0 };
  return {
    down: (pointerId = 1) => canvas.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId })),
    move: () => canvas.dispatchEvent(new PointerEvent('pointermove', { ...init, pointerId: 1, buttons: 1 })),
    up: () => {
      canvas.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1 }));
      canvas.dispatchEvent(new MouseEvent('click', { ...init, detail: 1 }));
    },
  };
};

const press = (element: Element, pointerId = 1) =>
  element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId }));
const lift = (pointerId = 1) => document.dispatchEvent(new PointerEvent('pointerup', { pointerId }));
const activate = (element: Element) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
const arrow = (element: Element, code: string) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, code }));

const screen = (omitted?: readonly string[]) => {
  const { runtime, id, item, floor } = markingStage(omitted);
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
  let at = floor.region.support;
  /** A frame of the review, asked to open at `site`, else where it was last asked to. */
  const shown = (site = at) => {
    at = site;
    controller.update(true, { target: { kind: 'vehicle', id }, operation: 'take_apart', site });
  };
  const close = () => controller.update(false);
  shown();
  const nameOf = ({ column, row }: Cell) => `${column},${row}`;
  const cell = (of: Cell) => root.querySelector<HTMLButtonElement>(`[data-plan-cell="${nameOf(of)}"]`)!;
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
  const job = () => runtime.inventory.vehicles.get(id)!.work;
  const finish = () => runtime.sim.scheduler.advance(job()!.work!.duration / runtime.sim.clock.ratio + 1);
  /** Starts, finishes the job and answers the size the tie-downs were fitted at, across and along the floor. */
  const fittedSize = () => {
    start().click();
    finish();
    return item.cargo && [item.cargo[0], item.cargo[2]];
  };
  const emptyHands = () => {
    for (const held of [runtime.inventory.hands.left, runtime.inventory.hands.right]) {
      if (held && !runtime.inventory.move(held, { kind: 'pile', pos: runtime.inventory.dropFeet()! }).ok) {
        throw new Error('The hands would not empty');
      }
    }
  };
  /** Takes the space off with both hands, and sets down whatever they are left holding. */
  const remove = (fittingId: string) => {
    emptyHands();
    const fitting = runtime.inventory.vehicles.get(id)!.fittings.find((owned) => owned.id === fittingId)!;
    const refused = session.crafting.servicePart({
      target: { kind: 'vehicle', vehicleId: id, site: { id: fittingId, ...copyVehicleWorkPlacement(fitting) } },
      operation: 'remove',
    });
    if (refused) {
      throw new Error(`The space would not come off: ${JSON.stringify(refused)}`);
    }
    finish();
    emptyHands();
    return fitting.item;
  };
  const offered = () => start().getAttribute('aria-disabled') === 'false';
  const back = () => controller.back();
  const parts = { runtime, id, item, floor, root, job, remove };
  return { ...parts, shown, close, back, cell, cells, corner, marked, offered, start, fittedSize };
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

it('keeps the click that ends a locked drag from pressing what it was let go over', () => {
  const { shown, cell, corner, marked, start, job } = screen();
  const from = corner();
  let under: Element = cell(from);
  const pointer = lockedPointer(() => under);
  pointer.down();
  shown();
  under = cell({ column: from.column + 1, row: from.row + 2 });
  pointer.move();
  under = start();
  pointer.up();
  shown();
  expect(marked()).toBe(6);
  expect(job()).toBeUndefined();
  // The next press on Start is its own click.
  pointer.down();
  pointer.up();
  expect(job()).toBeDefined();
});

it('keeps a drag’s release off a button though another pointer pressed meanwhile', () => {
  const { shown, cell, corner, marked, start, job, root } = screen();
  const from = corner();
  let under: Element = cell(from);
  const pointer = lockedPointer(() => under);
  pointer.down(1);
  shown();
  under = cell({ column: from.column + 1, row: from.row + 2 });
  pointer.move();
  under = root;
  pointer.down(2);
  under = start();
  pointer.up();
  shown();
  expect(job()).toBeUndefined();
  expect(marked()).toBe(6);
});

/** Draws the rectangle two wide and three long at `from` by the keys. */
const drawByKeys = (
  { shown, cell }: Pick<ReturnType<typeof screen>, 'shown' | 'cell'>,
  from: Cell,
  { across = 1, along = 2 } = {},
) => {
  activate(cell(from));
  shown();
  for (let step = 0; step < across; step++) {
    arrow(cell({ column: from.column + step, row: from.row }), 'ArrowRight');
  }
  for (let step = 0; step < along; step++) {
    arrow(cell({ column: from.column + across, row: from.row + step }), 'ArrowDown');
  }
  activate(cell({ column: from.column + across, row: from.row + along }));
  shown();
};

it('lets only the pointer that began a drag move it or end it', () => {
  const { shown, cell, corner, marked, offered } = screen();
  const from = corner();
  press(cell(from), 1);
  vi.spyOn(document, 'elementFromPoint').mockImplementation(() => cell({ column: from.column + 1, row: from.row + 2 }));
  document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 2 }));
  lift(2);
  shown();
  expect(marked()).toBe(1);
  expect(offered()).toBe(false);
  document.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1 }));
  lift(1);
  shown();
  expect(marked()).toBe(6);
  expect(offered()).toBe(true);
});

it.each([
  ['the pointer is cancelled', () => new PointerEvent('pointercancel', { pointerId: 1 })],
  ['the pointer lock is lost', () => new Event('pointerlockchange')],
])('leaves nothing to start of a drag when %s', (_, cancel) => {
  const { shown, cell, corner, marked, offered } = screen();
  press(cell(corner()));
  document.dispatchEvent(cancel());
  lift();
  shown();
  expect(marked()).toBe(0);
  expect(offered()).toBe(false);
});

it('keeps a drag left behind by closing the review off the next one', () => {
  const { shown, close, cell, corner, offered } = screen();
  press(cell(corner()));
  close();
  shown();
  activate(cell(corner()));
  lift();
  shown();
  expect(offered()).toBe(false);
});

it.each([
  ['pressed', (taken: Element) => press(taken) && lift()],
  ['activated by the keys', activate],
])('drops the rectangle drawn before when a taken cell is %s as a first corner', (_, choose) => {
  const stage = screen();
  const { shown, cell, cells, corner, marked, offered } = stage;
  drawByKeys(stage, corner());
  expect(offered()).toBe(true);
  choose(cell(cells().find(({ free }) => !free)!));
  shown();
  expect(marked()).toBe(0);
  expect(offered()).toBe(false);
});

it('steps back from a drawn rectangle before the review', () => {
  const stage = screen();
  const { corner, cells, marked, offered, back } = stage;
  drawByKeys(stage, corner());
  expect(back()).toBe(true);
  expect(marked()).toBe(0);
  expect(offered()).toBe(false);
  expect(cells()).not.toHaveLength(0);
  expect(back()).toBe(false);
});

/** A loaded space in hand, its plan open where it is offered on the floor. */
const loadedScreen = () => {
  const stage = screen();
  const { id, item, floor, shown, close } = stage;
  const { inventory, session } = stage.runtime;
  // A loaded space as one comes off a vehicle: a size of its own and something in its pocket.
  const loaded = inventory.create('cargo_space');
  loaded.cargo = [14, 20, 8];
  loaded.pockets = [[]];
  const held =
    inventory.move(item, { kind: 'pile', pos: inventory.dropFeet()! }).ok &&
    inventory.add(inventory.create('wrench'), { kind: 'pocket', owner: loaded, pocket: 0 }) &&
    inventory.add(loaded, { kind: 'hand', side: 'right' });
  if (!held) {
    throw new Error('The loaded space would not come to hand');
  }
  close();
  const offer = session.crafting.vehicleCargoOffers(id).find(({ support }) => support === floor.region.support)!;
  shown(offer.id);
  return { ...stage, placement: offer.placement! };
};

it('returns a loaded space to its offered outline, which Start takes, when a drag is cancelled', () => {
  const { root, shown, cell, start, job, placement } = loadedScreen();
  const outline = () =>
    [...root.querySelectorAll<HTMLElement>('[data-plan-marked="yes"]')].map((marked) => marked.dataset.planCell);
  const before = outline();
  expect(before.length).toBeGreaterThan(0);
  const [column, row] = before.at(-1)!.split(',').map(Number) as [number, number];
  press(cell({ column, row: row + 1 }));
  shown();
  expect(outline()).not.toEqual(before);
  document.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }));
  shown();
  expect(outline()).toEqual(before);
  start().click();
  expect((job()!.work as { site: { target: unknown } }).site.target).toMatchObject(placement);
});

it('steps back to where a loaded space was offered, and straight out while it stands there', () => {
  const { root, shown, offered, back } = loadedScreen();
  expect(offered()).toBe(true);
  expect(back()).toBe(false);
  arrow(root.querySelector('[data-plan-cell][tabindex="0"]')!, 'ArrowDown');
  shown();
  expect(offered()).toBe(false);
  expect(back()).toBe(true);
  expect(offered()).toBe(true);
  expect(back()).toBe(false);
});

it('follows what is taken off the floor and fitted to it', () => {
  const stage = screen([]);
  const { runtime, root, id, shown, corner, remove, start, job } = stage;
  const loads = () => root.querySelectorAll('.floor-plan-load').length;
  shown();
  expect(loads()).toBeGreaterThan(0);
  const factory = remove('bed_cargo');
  shown();
  expect(loads()).toBe(0);
  const hold = () =>
    expect(runtime.inventory.add(runtime.inventory.create(factory.type), { kind: 'hand', side: 'right' })).toBe(true);
  hold();
  shown();
  drawByKeys(stage, corner(), { across: 1, along: 0 });
  start().click();
  runtime.sim.scheduler.advance(job()!.work!.duration / runtime.sim.clock.ratio + 1);
  // A second set, so that the floor has a plan again.
  hold();
  shown();
  expect(loads()).toBe(2);
  const [added] = runtime.inventory.vehicles.get(id)!.fittings.filter(({ id: at }) => at.startsWith('cargo_'));
  remove(added!.id);
  shown();
  expect(loads()).toBe(0);
});
