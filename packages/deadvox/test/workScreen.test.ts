// @vitest-environment happy-dom
// The Work on screen against a producer of its own, so what it does with a target and a site holds for any kind of
// model and not only for the one kind content has.
import { conditionBand } from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import type { CraftRow } from '@skelly/presentation/internal/ui/craftReadout.ts';
import {
  eitherSites,
  type WorkSite,
  type WorkSiteProducer,
  type WorkTarget,
} from '@skelly/presentation/internal/ui/workSite.ts';
import { Group, Matrix4 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();
const target: WorkTarget = { kind: 'vehicle', id: 900 };

const row: CraftRow = {
  id: 'turn',
  name: 'Handle',
  itemName: 'Handle',
  kind: 'remove_part',
  length: '1',
  reason: undefined,
  components: [],
  qualities: [],
  skills: [],
  workstation: null,
};
const anchor = { position: [0, 0, 0], pickSize: [1, 1, 1], socketArt: false } as const;
const workable: WorkSite = {
  id: 'near',
  name: 'Near end',
  anchor,
  part: { name: 'Handle', condition: conditionBand(registry, 1) },
  services: [{ row, start: { kind: 'inventory.work', itemUid: 1, operation: 'continue' } }],
};
const readOnly: WorkSite = {
  id: 'far',
  name: 'Far end',
  anchor,
  part: { name: 'Plate', condition: workable.part!.condition, itemUid: 71 },
  services: [],
};

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) {
    close();
  }
});

const open = (initial: readonly WorkSite[], site?: string) => {
  let sites = initial;
  const root = document.createElement('section');
  document.body.append(root);
  const producer: WorkSiteProducer = {
    serves: (worked) => worked === target,
    name: () => 'Contraption',
    sites: () => [...sites],
    drawState: () => 0,
  };
  const session = {
    inventory: { registry },
    character: { knownRecipes: new Set<string>(), skills: {} },
    reach: () => ({ workstations: [] }),
    crafting: { startReason: () => undefined },
  } as unknown as Session;
  const dispatch = vi.fn(() => undefined);
  const details = vi.fn();
  const controller = mountCraftPanel(root, session, {
    dispatch,
    notice: vi.fn(),
    sites: producer,
    details,
    targetView: {
      pictures: { view: vi.fn() },
      depiction: () => ({ model: new Group(), dispose: () => undefined }),
      frame: () => new Matrix4(),
    },
    pickSpot: vi.fn(),
  });
  const show = () => controller.update(true, { target, operation: 'take_apart', site });
  show();
  closers.push(() => {
    controller.update(false);
    root.remove();
  });
  const find = <Found extends Element = HTMLElement>(selector: string) => root.querySelector<Found>(selector);
  return {
    root,
    dispatch,
    details,
    find,
    others: () => find<HTMLDetailsElement>('details.craft-others'),
    press: (selector: string) => find<HTMLButtonElement>(selector)!.click(),
    picks: () => [...root.querySelectorAll<HTMLElement>('[data-craft-socket]')].map((el) => el.dataset.craftSocket),
    services: () =>
      [...root.querySelectorAll<HTMLElement>('[data-craft-service]')].map((el) => el.dataset.craftService),
    /** The model changes while its review is open. */
    change: (next: readonly WorkSite[]) => {
      sites = next;
      show();
    },
  };
};

describe('a Work on review of sites with and without work', () => {
  it('numbers and starts only a site with work, and lists the rest under a closed group', () => {
    const screen = open([readOnly, workable]);
    expect(screen.picks()).toEqual(['near']);
    expect(screen.others()!.open).toBe(false);
    expect(screen.others()!.querySelector('[data-craft-slot]'), 'a closed group costs no rows').toBeNull();
    expect(screen.find('[data-craft-slot="near"]')!.closest('details')).toBeNull();
    expect(screen.find('.craft-start'), 'the site with work opens first').not.toBeNull();

    screen.press('details.craft-others summary');
    expect(screen.others()!.open, 'the player opens the group').toBe(true);
    expect(screen.others()!.querySelector('[data-craft-slot="far"]')).not.toBeNull();
    expect(screen.find('[data-craft-slot="far"] .craft-slot-number')!.textContent).toBe('');
    screen.press('[data-craft-slot="far"]');
    expect(screen.find('.craft-start'), 'a site without work commits nothing').toBeNull();
  });

  it('starts the group open when no site has work', () => {
    const screen = open([readOnly]);
    expect(screen.others()!.open).toBe(true);
    expect(screen.picks()).toEqual([]);
    expect(screen.find('.craft-start')).toBeNull();
  });

  it('opens at a named site, opening the group that holds it', () => {
    const screen = open([workable, readOnly], 'far');
    expect(screen.find('[data-craft-slot-section]')!.dataset.craftSlotSection).toBe('far');
    expect(screen.others()!.open).toBe(true);
  });

  it('leaves the pick behind with a site that is gone, and keeps the group as the player left it', () => {
    const empty = (id: string, spares: readonly string[]): WorkSite => ({
      id,
      name: id,
      services: spares.map((spare) => ({ row: { ...row, id: spare, kind: 'fit_part' }, start: undefined })),
    });
    const right = empty('right', ['c']);
    const screen = open([empty('left', ['a', 'b']), right, readOnly]);
    screen.press('[data-craft-service="b"]');
    screen.press('details.craft-others summary');

    screen.change([right, readOnly]);
    expect(screen.find('[data-craft-slot-section]')!.dataset.craftSlotSection).toBe('right');
    expect(screen.services(), 'the site offers only its own spare').toEqual(['c']);
    expect(screen.others()!.open).toBe(true);
  });

  it('offers a pick on the model just while a site with work has a place on it', () => {
    const { anchor: _, ...unplaced } = workable;
    const screen = open([workable, readOnly]);

    screen.change([unplaced, readOnly]);
    expect(screen.picks()).toEqual([]);

    screen.change([workable, readOnly]);
    expect(screen.picks()).toEqual(['near']);
  });

  it("asks for a part's item details from its name", () => {
    const screen = open([workable, readOnly], 'far');
    screen.press('[data-craft-details="far"]');
    expect(screen.details).toHaveBeenCalledExactlyOnceWith(71, 'far');
    expect(screen.dispatch).not.toHaveBeenCalled();
  });
});

describe('a Work on review of another model', () => {
  it('redraws for a vehicle that has the number of the piece it was reviewing', () => {
    const root = document.createElement('section');
    document.body.append(root);
    // One reach throughout, so only the target can ask for the redraw.
    const reach = { workstations: [] };
    const session = {
      inventory: { registry },
      character: { knownRecipes: new Set<string>(), skills: {} },
      reach: () => reach,
      crafting: { startReason: () => undefined },
    } as unknown as Session;
    const controller = mountCraftPanel(root, session, {
      dispatch: vi.fn(() => undefined),
      notice: vi.fn(),
      sites: {
        serves: () => true,
        name: ({ kind }) => kind,
        sites: () => [readOnly],
        drawState: () => 0,
      },
      details: vi.fn(),
      pickSpot: vi.fn(),
    });
    closers.push(() => {
      controller.update(false);
      root.remove();
    });
    const piece = { kind: 'piece', id: 900, piece: {} } as unknown as WorkTarget;
    controller.update(true, { target: piece, operation: 'take_apart' });
    const reviewed = root.textContent;
    controller.update(true, { target, operation: 'take_apart' });

    expect(root.textContent).not.toBe(reviewed);
  });
});

describe('a Work on review of a piece no producer serves', () => {
  it('reviews the whole piece, asking the producers nothing about it', () => {
    const root = document.createElement('section');
    document.body.append(root);
    const type = [...registry.furniture.values()].find(({ takeApart }) => takeApart && !takeApart.parts)!;
    const session = {
      inventory: { registry, entities: { defOf: () => type } },
      character: { knownRecipes: new Set<string>(), skills: {} },
      reach: () => ({ workstations: [] }),
      crafting: {
        startReason: () => undefined,
        previewTakeApartEntity: () => ({ plan: undefined, refusal: undefined }),
      },
    } as unknown as Session;
    const unasked = () => {
      throw new Error('A producer was asked about a target it does not serve');
    };
    const controller = mountCraftPanel(root, session, {
      dispatch: vi.fn(() => undefined),
      notice: vi.fn(),
      sites: eitherSites({ serves: () => false, name: unasked, sites: unasked, drawState: unasked }),
      details: vi.fn(),
      pickSpot: vi.fn(),
    });
    closers.push(() => {
      controller.update(false);
      root.remove();
    });
    const piece = { kind: 'piece', id: 7, piece: { uid: 7, type: type.id } } as unknown as WorkTarget;
    controller.update(true, { target: piece, operation: 'take_apart' });

    expect(root.querySelector('.craft-start')).not.toBeNull();
  });
});
